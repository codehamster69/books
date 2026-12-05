import crypto from 'crypto';
import test from 'tape';
import {
  AdaequareClient,
  aesDecrypt,
  aesEncrypt,
  findDuplicateIrn,
  formatIrpMessage,
  IrpConfig,
  NicClient,
  nicErrors,
} from '../irpApi';

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
};

function fakeFetch(
  handler: (call: Call) => { status?: number; body: unknown }
) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url: String(url),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body as string | undefined,
    };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

const base: IrpConfig = {
  provider: 'adaequare',
  sandbox: true,
  gstin: '29AAAAA0000A1Z5',
  username: 'apiuser',
  password: 'secret-pass',
  clientId: 'app-id',
  clientSecret: 'app-secret',
};

const irnDetails = {
  AckNo: 112010036563310,
  AckDt: '2026-04-15 11:05:00',
  Irn: 'a'.repeat(64),
  SignedInvoice: 'x.y.z',
  SignedQRCode: 'q.r.s',
  Status: 'ACT',
};

test('formatIrpMessage and findDuplicateIrn', (t) => {
  const { codes } = formatIrpMessage(
    '2174 : only IGST applies, 3095 : Supplier GSTIN is inactive'
  );
  t.deepEqual(codes, ['2174', '3095']);
  t.equal(
    findDuplicateIrn([{ InfCd: 'DUPIRN', Desc: { AckNo: 1, Irn: 'abc' } }]),
    'abc'
  );
  t.equal(findDuplicateIrn([{ Desc: '{"Irn":"def"}' }]), 'def');
  t.equal(findDuplicateIrn(null), '');
  t.end();
});

test('Adaequare: logs in once, sends plain JSON with the user headers', async (t) => {
  const { fetcher, calls } = fakeFetch((call) => {
    if (call.url.includes('/gsp/authenticate')) {
      return {
        body: { access_token: 'tok', token_type: 'Bearer', expires_in: 3600 },
      };
    }
    return {
      body: { success: true, message: 'IRN generated', result: irnDetails },
    };
  });
  const client = new AdaequareClient(base, fetcher);
  const invoice = { Version: '1.1', DocDtls: { No: 'SINV-1' } };
  const first = await client.generateIrn(invoice);
  const second = await client.generateIrn(invoice);
  t.ok(first.ok && second.ok, 'both succeed');
  t.equal(
    calls.filter((c) => c.url.includes('authenticate')).length,
    1,
    'token reused'
  );
  const auth = calls[0];
  t.equal(auth.headers.gspappid, 'app-id');
  t.equal(auth.headers.gspappsecret, 'app-secret');
  const gen = calls[1];
  t.equal(gen.url, 'https://gsp.adaequare.com/test/enriched/ei/api/invoice');
  t.equal(gen.headers.authorization, 'Bearer tok');
  t.equal(gen.headers.user_name, 'apiuser');
  t.equal(gen.headers.password, 'secret-pass');
  t.equal(gen.headers.gstin, '29AAAAA0000A1Z5');
  t.ok(
    gen.headers.requestid &&
      gen.headers.requestid !== calls[2].headers.requestid,
    'unique request ids'
  );
  t.deepEqual(JSON.parse(gen.body!), invoice, 'body is the invoice as is');
  t.equal(first.ok && first.data.Irn, irnDetails.Irn);
});

test('Adaequare: production URL, duplicate IRN is fetched, 401 refreshes once', async (t) => {
  let authCount = 0;
  let rejected = false;
  const { fetcher, calls } = fakeFetch((call) => {
    if (call.url.includes('/gsp/authenticate')) {
      authCount += 1;
      return {
        body: {
          access_token: `tok${authCount}`,
          token_type: 'Bearer',
          expires_in: 3600,
        },
      };
    }
    if (call.url.endsWith('/enriched/ei/api/invoice')) {
      if (!rejected) {
        rejected = true;
        return { status: 401, body: { message: 'expired' } };
      }
      return {
        body: {
          success: false,
          message: '2150 : Duplicate IRN',
          result: [
            { InfCd: 'DUPIRN', Desc: { AckNo: 1, AckDt: 'x', Irn: 'dup-irn' } },
          ],
        },
      };
    }
    if (call.url.includes('/enriched/ei/api/invoice/irn?irn=dup-irn')) {
      return {
        body: { success: true, result: { ...irnDetails, Irn: 'dup-irn' } },
      };
    }
    return { status: 404, body: {} };
  });
  const client = new AdaequareClient({ ...base, sandbox: false }, fetcher);
  const res = await client.generateIrn({});
  t.ok(res.ok, 'recovered');
  t.equal(res.ok && res.data.Irn, 'dup-irn');
  t.equal(authCount, 2, 'logged in again after 401');
  t.ok(
    calls.every(
      (c) =>
        c.url.startsWith('https://gsp.adaequare.com/') &&
        !c.url.includes('/test/')
    )
  );
});

test('Adaequare: errors, cancel and e-way bill', async (t) => {
  const { fetcher, calls } = fakeFetch((call) => {
    if (call.url.includes('/gsp/authenticate')) {
      return {
        body: { access_token: 'tok', token_type: 'Bearer', expires_in: 3600 },
      };
    }
    if (call.url.endsWith('/invoice/cancel')) {
      return {
        body: { success: false, message: '9999 : Invoice is not active' },
      };
    }
    if (call.url.endsWith('/ewaybill')) {
      return {
        body: {
          success: true,
          result: { EwbNo: 141001234567, EwbDt: 'd', EwbValidTill: 'v' },
        },
      };
    }
    return {
      body: {
        success: false,
        message:
          '2174 : For inter-state supply, only IGST amount is applicable',
      },
    };
  });
  const client = new AdaequareClient(base, fetcher);
  const bad = await client.generateIrn({});
  t.notOk(bad.ok);
  t.equal(!bad.ok && bad.code, '2174');
  t.ok(!bad.ok && bad.error.includes('only IGST'));

  const cancelled = await client.cancelIrn('irn1', '2', 'typo');
  t.ok(cancelled.ok, '9999 means already cancelled');
  const cancelCall = calls.find((c) => c.url.endsWith('/invoice/cancel'))!;
  t.deepEqual(JSON.parse(cancelCall.body!), {
    Irn: 'irn1',
    Cnlrsn: '2',
    Cnlrem: 'typo',
  });

  const ewb = await client.generateEwb({
    Irn: 'irn1',
    Distance: 0,
    TransMode: '2',
    TransDocNo: 'RR-1',
    TransDocDt: '15/04/2026',
  });
  t.ok(ewb.ok);
  const ewbBody = JSON.parse(
    calls.find((c) => c.url.endsWith('/ewaybill'))!.body!
  );
  t.equal(ewbBody.TrnDocNo, 'RR-1', 'Adaequare field names');
  t.equal(ewbBody.TrnDocDt, '15/04/2026');
  t.notOk('TransDocNo' in ewbBody);
});

test('Adaequare: bad GSP keys give a clear error', async (t) => {
  const { fetcher } = fakeFetch(() => ({
    status: 401,
    body: { error: 'invalid_client', error_description: 'Bad credentials' },
  }));
  const client = new AdaequareClient(base, fetcher);
  const res = await client.generateIrn({});
  t.notOk(res.ok);
  t.ok(
    !res.ok && res.error.includes('Bad credentials'),
    !res.ok ? res.error : ''
  );
});

test('AES helpers round trip', (t) => {
  const key = crypto.randomBytes(32);
  t.equal(aesDecrypt(aesEncrypt('hello', key), key).toString(), 'hello');
  t.end();
});

test('NIC direct: encrypted login and IRN, duplicate recovery', async (t) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const sek = crypto.randomBytes(32);
  let loginPayload: Record<string, unknown> = {};
  let sentInvoice: unknown = null;
  let generated = 0;

  const { fetcher, calls } = fakeFetch((call) => {
    if (call.url.endsWith('/eivital/v1.04/auth')) {
      const data = JSON.parse(call.body!).Data as string;
      const decrypted = crypto.privateDecrypt(
        { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(data, 'base64')
      );
      loginPayload = JSON.parse(
        Buffer.from(decrypted.toString(), 'base64').toString()
      );
      const appKey = Buffer.from(String(loginPayload.AppKey), 'base64');
      return {
        body: {
          Status: 1,
          Data: {
            ClientId: 'cid',
            UserName: 'apiuser',
            AuthToken: 'auth-token',
            Sek: aesEncrypt(sek, appKey),
            TokenExpiry: '2099-01-01 10:00:00',
          },
        },
      };
    }
    if (call.url.endsWith('/eicore/v1.03/Invoice')) {
      sentInvoice = JSON.parse(
        aesDecrypt(JSON.parse(call.body!).Data, sek).toString()
      );
      generated += 1;
      if (generated === 1) {
        return {
          body: {
            Status: '1',
            Data: aesEncrypt(JSON.stringify(irnDetails), sek),
          },
        };
      }
      return {
        body: {
          Status: 0,
          ErrorDetails: [{ ErrorCode: '2150', ErrorMessage: 'Duplicate IRN' }],
          InfoDtls: [{ InfCd: 'DUPIRN', Desc: { AckNo: 1, Irn: 'dup' } }],
        },
      };
    }
    if (call.url.endsWith('/eicore/v1.03/Invoice/irn/dup')) {
      return {
        body: {
          Status: 1,
          Data: aesEncrypt(JSON.stringify({ ...irnDetails, Irn: 'dup' }), sek),
        },
      };
    }
    return { status: 404, body: {} };
  });

  const client = new NicClient(
    {
      ...base,
      provider: 'nic',
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    },
    fetcher
  );
  const res = await client.generateIrn({ DocDtls: { No: 'SINV-1' } });
  t.ok(res.ok, 'generated');
  t.equal(res.ok && res.data.Irn, irnDetails.Irn);
  t.equal(loginPayload.UserName, 'apiuser');
  t.equal(loginPayload.Password, 'secret-pass');
  t.equal(Buffer.from(String(loginPayload.AppKey), 'base64').length, 32);
  t.deepEqual(
    sentInvoice,
    { DocDtls: { No: 'SINV-1' } },
    'payload encrypted with the SEK'
  );

  const gen = calls[1];
  t.equal(gen.url, 'https://einv-apisandbox.nic.in/eicore/v1.03/Invoice');
  t.equal(gen.headers.AuthToken, 'auth-token');
  t.equal(gen.headers.client_id, 'app-id');
  t.equal(gen.headers.client_secret, 'app-secret');
  t.equal(gen.headers.Gstin, '29AAAAA0000A1Z5');
  t.equal(gen.headers.user_name, 'apiuser');

  const dup = await client.generateIrn({});
  t.ok(dup.ok, 'duplicate recovered');
  t.equal(dup.ok && dup.data.Irn, 'dup');
  t.equal(calls.filter((c) => c.url.endsWith('/auth')).length, 1, 'one login');
});

test('NIC direct: missing public key and login errors', async (t) => {
  const { fetcher } = fakeFetch(() => ({
    body: {
      Status: 0,
      ErrorDetails: [
        { ErrorCode: '1004', ErrorMessage: 'Header GSTIN is required' },
      ],
    },
  }));
  const noKey = new NicClient({ ...base, provider: 'nic' }, fetcher);
  const res = await noKey.generateIrn({});
  t.ok(!res.ok && res.error.includes('public key'));

  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const client = new NicClient(
    {
      ...base,
      provider: 'nic',
      sandbox: false,
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    },
    fetcher
  );
  const failed = await client.generateIrn({});
  t.ok(
    !failed.ok && failed.error.includes('1004: Header GSTIN is required'),
    !failed.ok ? failed.error : ''
  );
});

test('nicErrors reads a list or a Base64 string of one', (t) => {
  const list = [{ ErrorCode: '2150', ErrorMessage: 'Duplicate IRN' }];
  t.equal(nicErrors({ ErrorDetails: list }).text, '2150: Duplicate IRN');
  const encoded = Buffer.from(JSON.stringify(list)).toString('base64');
  t.deepEqual(nicErrors({ ErrorDetails: encoded }).codes, ['2150']);
  t.equal(
    nicErrors({ ErrorDetails: 'not base64 json' }).text,
    'not base64 json'
  );
  t.equal(nicErrors({}).text, '');
  t.end();
});
