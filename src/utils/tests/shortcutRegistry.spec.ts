import test from 'tape';
import {
  matchesShortcut,
  routeShortcut,
  shortcutRegistry,
} from '../shortcutRegistry';

test('shortcut registry exposes the shared action and display contract', (t) => {
  const actions = [
    'contra',
    'payment',
    'receipt',
    'journal',
    'sales',
    'purchase',
    'creditNote',
    'debitNote',
    'advance',
    'back',
    'accept',
    'palette',
    'quickCreate',
    'help',
  ] as const;

  for (const action of actions) {
    t.ok(shortcutRegistry[action].code, `${action} has a key code`);
    t.ok(shortcutRegistry[action].label, `${action} has a display label`);
  }

  t.deepEqual(shortcutRegistry.contra.voucher, {
    schemaName: 'Contra Entry',
  });
  t.equal(shortcutRegistry.payment.voucher?.schemaName, 'Payment');
  t.deepEqual(shortcutRegistry.payment.voucher?.values, { type: 'Pay' });
  t.deepEqual(shortcutRegistry.receipt.voucher, {
    schemaName: 'Payment',
    values: { type: 'Receive' },
  });
  t.equal(shortcutRegistry.sales.voucher?.requiresReturn, true);
  t.equal(shortcutRegistry.purchase.voucher?.requiresReturn, true);
  t.equal(shortcutRegistry.creditNote.voucher?.requiresReturn, true);
  t.equal(shortcutRegistry.debitNote.voucher?.requiresReturn, true);
  t.end();
});

test('matchesShortcut requires the exact configured modifiers', (t) => {
  const chord = { code: 'KeyP', ctrl: true, label: 'Payment' };
  t.ok(matchesShortcut(chord, { code: 'KeyP', ctrlKey: true }));
  t.notOk(matchesShortcut(chord, { code: 'KeyP' }));
  t.notOk(
    matchesShortcut(chord, { code: 'KeyP', ctrlKey: true, shiftKey: true })
  );
  t.notOk(
    matchesShortcut(chord, { code: 'KeyP', ctrlKey: true, altKey: true })
  );
  t.notOk(
    matchesShortcut(chord, { code: 'KeyP', ctrlKey: true, metaKey: true })
  );
  t.end();
});

test('accept recognizes Enter from the keypad', (t) => {
  t.ok(matchesShortcut(shortcutRegistry.accept, { code: 'NumpadEnter' }));
  t.ok(matchesShortcut(shortcutRegistry.accept, { code: 'Enter' }));
  t.end();
});

test('shortcut routing ignores repeat, IME, and prevented key events', (t) => {
  const event = { code: shortcutRegistry.help.code };
  t.equal(routeShortcut(event), 'help');
  t.equal(routeShortcut({ ...event, repeat: true }), undefined);
  t.equal(routeShortcut({ ...event, isComposing: true }), undefined);
  t.equal(routeShortcut({ ...event, defaultPrevented: true }), undefined);
  t.end();
});
