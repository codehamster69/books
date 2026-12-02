import { assertDoesNotThrow } from 'backend/database/tests/helpers';
import JSZip from 'jszip';
import { Money } from 'pesa';
import { ModelNameEnum } from 'models/types';
import { Importer } from 'src/importer';
import {
  generateImportTemplateXLSX,
  getImportTemplateData,
  getImportTemplateSpec,
  importTemplateSpecs,
} from 'src/importTemplates';
import test from 'tape';
import { generateCSV, parseCSV } from 'utils/csvParser';
import { generateXLSX, parseXLSX } from 'utils/xlsx';
import { closeTestFyo, getTestFyo, setupTestFyo } from './helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const expectedSchemas = [
  ModelNameEnum.Party,
  ModelNameEnum.Item,
  ModelNameEnum.Account,
  ModelNameEnum.JournalEntry,
  ModelNameEnum.SalesInvoice,
  ModelNameEnum.PurchaseInvoice,
];

test('a template exists for each requested doctype', (t) => {
  t.deepEqual(
    importTemplateSpecs.map((s) => s.schemaName),
    expectedSchemas
  );
  t.end();
});

test('template headers match the importer fields', (t) => {
  for (const spec of importTemplateSpecs) {
    const importer = new Importer(spec.schemaName, fyo);
    const { headerRows, exampleRows } = getImportTemplateData(importer, spec);
    const [schemaLabels, labels, keys] = headerRows;

    t.deepEqual(keys, spec.fieldKeys, `${spec.schemaName} keys`);
    keys.forEach((key, i) => {
      const tf = importer.templateFieldsMap.get(key);
      t.ok(tf, `${key} is an importer field`);
      t.equal(labels[i], tf?.label, `${key} label`);
      t.equal(schemaLabels[i], tf?.schemaLabel, `${key} schema label`);
    });

    const keySet = new Set(keys);
    for (const row of spec.exampleRows) {
      for (const key of Object.keys(row)) {
        t.ok(keySet.has(key), `${spec.schemaName} example key ${key} exists`);
      }
    }

    t.ok(
      exampleRows.every((r) => r.length === keys.length),
      `${spec.schemaName} example rows align with columns`
    );

    const required = [...importer.templateFieldsMap.values()].filter(
      (f) => f.required && f.schemaName === spec.schemaName
    );
    for (const f of required) {
      t.ok(
        keySet.has(f.fieldKey),
        `${spec.schemaName} includes required ${f.fieldKey}`
      );
    }
  }
  t.end();
});

test('generated xlsx has a template sheet and an instructions sheet', async (t) => {
  for (const spec of importTemplateSpecs) {
    const importer = new Importer(spec.schemaName, fyo);
    const bytes = await generateImportTemplateXLSX(importer);
    t.ok(bytes?.length, `${spec.schemaName} xlsx generated`);

    const zip = await JSZip.loadAsync(bytes!);
    const workbook = await zip.file('xl/workbook.xml')!.async('string');
    t.ok(workbook.includes('name="Template"'), 'sheet 1 name');
    t.ok(workbook.includes('name="Instructions"'), 'sheet 2 name');

    const { headerRows } = getImportTemplateData(importer, spec);
    t.deepEqual(await parseXLSX(bytes!), headerRows, 'first sheet is headers');

    const instructions = await zip
      .file('xl/worksheets/sheet2.xml')!
      .async('string');
    t.ok(
      instructions.includes('Allowed values'),
      'instructions has allowed values'
    );
  }

  t.equal(
    await generateImportTemplateXLSX(new Importer(ModelNameEnum.Tax, fyo)),
    null,
    'no template for unlisted doctype'
  );
  t.equal(getImportTemplateSpec('Nope'), undefined);
  t.end();
});

test('example rows import through the importer', async (t) => {
  // Records the later templates refer to
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Sample Supplier',
      role: 'Supplier',
    })
    .sync();

  for (const spec of importTemplateSpecs) {
    const importer = new Importer(spec.schemaName, fyo);
    const { headerRows, exampleRows } = getImportTemplateData(importer, spec);
    const parsed = [headerRows[2], ...exampleRows];

    importer.selectParsed(parsed);
    t.equal(
      importer.checkCellErrors().length,
      0,
      `${spec.schemaName} no cell errors`
    );
    t.deepEqual(
      await importer.checkLinks(),
      [],
      `${spec.schemaName} all links exist`
    );
    t.doesNotThrow(() => importer.populateDocs(), `${spec.schemaName} docs`);
    t.ok(importer.docs.length > 0, `${spec.schemaName} has docs`);
    for (const doc of importer.docs) {
      await assertDoesNotThrow(
        async () => await doc.sync(),
        `${spec.schemaName} synced`
      );
    }

    if (spec.schemaName === ModelNameEnum.Item) {
      const item = await fyo.doc.getDoc(ModelNameEnum.Item, 'Sample Item');
      t.ok(fyo.pesa(500).eq(item.rate as Money), 'item rate');
    }
  }
});

test('an xlsx with the same data as a csv imports identically', async (t) => {
  for (const spec of importTemplateSpecs) {
    const importer = new Importer(spec.schemaName, fyo);
    const { headerRows, exampleRows } = getImportTemplateData(importer, spec);
    const matrix = [headerRows[2], ...exampleRows];

    const csv = generateCSV(matrix);
    const fromCsv = new Importer(spec.schemaName, fyo);
    const fromXlsx = new Importer(spec.schemaName, fyo);
    t.ok(fromCsv.selectFile(csv), 'csv selected');
    t.ok(
      await fromXlsx.selectXLSX(
        await generateXLSX([{ name: 'Sheet1', rows: matrix }])
      ),
      'xlsx selected'
    );

    t.deepEqual(parseCSV(csv), matrix, `${spec.schemaName} csv rows`);
    t.deepEqual(
      fromXlsx.assignedTemplateFields,
      fromCsv.assignedTemplateFields,
      `${spec.schemaName} same columns`
    );
    t.deepEqual(
      fromXlsx.valueMatrix,
      fromCsv.valueMatrix,
      `${spec.schemaName} same value matrix`
    );
  }
  t.end();
});

closeTestFyo(fyo, __filename);
