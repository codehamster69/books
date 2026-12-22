import { getDbError, NotFoundError, ValueError } from 'fyo/utils/errors';
import { knex, Knex } from 'knex';
import { isEqual } from 'lodash';
import auditSchema from '../../schemas/core/AuditLog.json';
import { appendAuditLog, AuditAction, initializeAuditLog } from './auditLog';
import {
  createVoucherState,
  readVoucherTable,
  writeVoucherState,
} from './voucherState';
import {
  Field,
  FieldTypeEnum,
  RawValue,
  Schema,
  SchemaMap,
  TargetField,
} from '../../schemas/types';
import {
  getIsNullOrUndef,
  getRandomString,
  getValueMapFromList,
} from '../../utils';
import { DatabaseBase, GetAllOptions, QueryFilter } from '../../utils/db/types';
import { getDefaultMetaFieldValueMap, sqliteTypeMap, SYSTEM } from '../helpers';
import { getIndexName, tableIndexes } from './indexes';
import type { WriteContext } from './users';
import {
  AlterConfig,
  ColumnDiff,
  FieldValueMap,
  GetQueryBuilderOptions,
  MigrationConfig,
  NonExtantConfig,
  SingleValue,
  UpdateSinglesConfig,
} from './types';
import { dayAfter, dayStart, isDateOnly } from 'utils/localDay';

type FilterTuple = [string, unknown, unknown];

const unauditedTables = new Set([
  'PatchRun',
  'ERPNextSyncQueue',
  'FetchFromERPNextQueue',
  'IntegrationErrorLog',
]);

/**
 * # DatabaseCore
 * This is the ORM, the DatabaseCore interface (function signatures) should be
 * replicated by the frontend demuxes and all the backend muxes.
 *
 * ## Db Core Call Sequence
 *
 * 1. Init core: `const db = new DatabaseCore(dbPath)`.
 * 2. Connect db: `db.connect()`. This will allow for raw queries to be executed.
 * 3. Set schemas: `db.setSchemaMap(schemaMap)`. This will allow for ORM functions to be executed.
 * 4. Migrate: `await db.migrate()`. This will create absent tables and update the tables' shape.
 * 5. ORM function execution: `db.get(...)`, `db.insert(...)`, etc.
 * 6. Close connection: `await db.close()`.
 *
 * Note: Meta values: created, modified, createdBy, modifiedBy are set by DatabaseCore
 * only for schemas that are SingleValue. Else they have to be passed by the caller in
 * the `fieldValueMap`.
 */

export default class DatabaseCore extends DatabaseBase {
  knex?: Knex;
  typeMap = sqliteTypeMap;
  dbPath: string;
  schemaMap: SchemaMap = {};
  connectionParams: Knex.Config;

  constructor(dbPath?: string) {
    super();
    this.dbPath = dbPath ?? ':memory:';
    this.connectionParams = {
      client: 'better-sqlite3',
      connection: {
        filename: this.dbPath,
      },
      useNullAsDefault: true,
      asyncStackTraces: process.env.NODE_ENV === 'development',
    };
  }

  static async getCountryCode(dbPath: string): Promise<string> {
    let countryCode = 'in';
    const db = new DatabaseCore(dbPath);
    await db.connect();

    let query: { value: string }[] = [];
    try {
      query = (await db.knex!('SingleValue').where({
        fieldname: 'countryCode',
        parent: 'SystemSettings',
      })) as { value: string }[];
    } catch {
      // Database not inialized and no countryCode passed
    }

    if (query.length > 0) {
      countryCode = query[0].value;
    }

    await db.close();
    return countryCode;
  }

  /** Called before every document write; throws to refuse it. */
  writeGuard?: (context: WriteContext) => void;

  setSchemaMap(schemaMap: SchemaMap) {
    this.schemaMap = schemaMap;
  }

  async connect() {
    this.knex = knex(this.connectionParams);
    await this.knex.raw('PRAGMA foreign_keys=ON');
  }

  async close() {
    await this.knex!.destroy();
  }

  async migrate(config: MigrationConfig = {}) {
    const { create, alter } = await this.#getCreateAlterList();
    const needsAudit = !(await this.#tableExists('AuditLog'));
    const hasSingleValueTable = !create.includes('SingleValue');
    let singlesConfig: UpdateSinglesConfig = {
      update: [],
      updateNonExtant: [],
    };

    if (hasSingleValueTable) {
      singlesConfig = await this.#getSinglesUpdateList();
    }

    const shouldMigrate = !!(
      needsAudit ||
      create.length ||
      alter.length ||
      singlesConfig.update.length ||
      singlesConfig.updateNonExtant.length
    );

    if (!shouldMigrate) {
      await this.ensureIndexes();
      return;
    }

    await config.pre?.();
    for (const schemaName of create) {
      await this.#createTable(schemaName);
    }

    for (const config of alter) {
      await this.#alterTable(config);
    }

    if (needsAudit) {
      await this.#installAuditTrail();
    }
    if (!hasSingleValueTable) {
      singlesConfig = await this.#getSinglesUpdateList();
    }
    await this.#initializeSingles(singlesConfig);
    await this.ensureIndexes();
    await config.post?.();
  }

  // The pre-0.5 importer copies rows into an empty temporary file. The normal
  // migration anchors the imported ledger after the legacy repairs have run.
  async createLegacyImportTables() {
    await this.#transaction(async (db) => {
      for (const schema of Object.values(db.schemaMap)) {
        if (schema && !schema.isSingle && schema.name !== 'AuditLog') {
          await db.#createTable(schema.name);
        }
      }
    });
  }

  async #installAuditTrail() {
    await this.knex!.transaction(async (trx) => {
      if (await trx.schema.hasTable('AuditLog')) {
        return;
      }
      // Both tables are installed atomically. Never re-anchor an erased trail.
      if (await trx.schema.hasTable('VoucherState')) {
        return;
      }
      await trx.schema.createTable('AuditLog', (table) => {
        for (const field of auditSchema.fields as Field[]) {
          if (field.fieldname === 'seq') {
            table.increments('seq');
          } else if (field.fieldname === 'name') {
            table.text('name').notNullable().unique();
          } else {
            this.#buildColumnForTable(table, field);
          }
        }
      });
      await createVoucherState(trx);
      await initializeAuditLog(trx);
    });
  }

  // Each write gets its own ORM bound to the transaction's connection.
  // Unrelated reads/writes on the manager can never join an in-flight write.
  #transaction<T>(
    work: (db: DatabaseCore, trx: Knex.Transaction) => Promise<T>
  ) {
    return this.knex!.transaction(async (trx) => {
      const db = new DatabaseCore(this.dbPath);
      db.schemaMap = this.schemaMap;
      db.knex = trx;
      db.writeGuard = this.writeGuard;
      return work(db, trx);
    });
  }

  readTable(schemaName: string) {
    return readVoucherTable(this.knex!, this.schemaMap[schemaName]!);
  }

  /**
   * Creates the secondary indexes listed in `./indexes.ts` and a `parent`
   * index on every child table. Idempotent: existing indexes are left as is.
   */
  async ensureIndexes() {
    for (const [schemaName, schema] of Object.entries(this.schemaMap)) {
      if (!schema || schema.isSingle || schema.isAbstract) {
        continue;
      }

      const specs = [...(tableIndexes[schemaName] ?? [])];
      if (schema.isChild) {
        specs.unshift(['parent']);
      }

      if (!specs.length || !(await this.#tableExists(schemaName))) {
        continue;
      }

      const columns = new Set(await this.#getTableColumns(schemaName));
      for (const spec of specs) {
        if (!spec.every((c) => columns.has(c))) {
          continue;
        }

        const name = getIndexName(schemaName, spec);
        const cols = spec.map((c) => `"${c}"`).join(', ');
        await this.knex!.raw(
          `CREATE INDEX IF NOT EXISTS "${name}" ON "${schemaName}" (${cols})`
        );
      }
    }
  }

  async #getCreateAlterList() {
    const create: string[] = [];
    const alter: AlterConfig[] = [];

    for (const [schemaName, schema] of Object.entries(this.schemaMap)) {
      if (!schema || schema.isSingle || schemaName === 'AuditLog') {
        continue;
      }

      const exists = await this.#tableExists(schemaName);
      if (!exists) {
        create.push(schemaName);
        continue;
      }

      const diff: ColumnDiff = await this.#getColumnDiff(schemaName);
      const newForeignKeys: Field[] = await this.#getNewForeignKeys(schemaName);
      if (diff.added.length || diff.removed.length || newForeignKeys.length) {
        alter.push({
          schemaName,
          diff,
          newForeignKeys,
        });
      }
    }

    return { create, alter };
  }

  async exists(schemaName: string, name?: string): Promise<boolean> {
    const schema = this.schemaMap[schemaName] as Schema;
    if (schema.isSingle) {
      return this.#singleExists(schemaName);
    }

    let row = [];
    try {
      const qb = this.knex!(schemaName);
      if (name !== undefined) {
        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        qb.where({ name });
      }
      row = await qb.limit(1);
    } catch (err) {
      if (getDbError(err as Error) !== NotFoundError) {
        throw err;
      }
    }
    return row.length > 0;
  }

  async insert(
    schemaName: string,
    fieldValueMap: FieldValueMap
  ): Promise<FieldValueMap> {
    await this.#transaction((db, trx) =>
      db.#write(trx, schemaName, 'insert', fieldValueMap)
    );
    return fieldValueMap;
  }

  async get(
    schemaName: string,
    name = '',
    fields?: string | string[]
  ): Promise<FieldValueMap> {
    const schema = this.schemaMap[schemaName] as Schema;
    if (!schema.isSingle && !name) {
      throw new ValueError('name is mandatory');
    }

    /**
     * If schema is single return all the values
     * of the single type schema, in this case field
     * is ignored.
     */
    let fieldValueMap: FieldValueMap = {};
    if (schema.isSingle) {
      return await this.#getSingle(schemaName);
    }

    if (typeof fields === 'string') {
      fields = [fields];
    }

    if (fields === undefined) {
      fields = schema.fields.filter((f) => !f.computed).map((f) => f.fieldname);
    }

    /**
     * Separate table fields and non table fields
     */
    const allTableFields: TargetField[] = this.#getTableFields(schemaName);
    const allTableFieldNames: string[] = allTableFields.map((f) => f.fieldname);
    const tableFields: TargetField[] = allTableFields.filter((f) =>
      fields!.includes(f.fieldname)
    );
    const nonTableFieldNames: string[] = fields.filter(
      (f) => !allTableFieldNames.includes(f)
    );

    /**
     * If schema is not single then return specific fields
     * if child fields are selected, all child fields are returned.
     */
    if (nonTableFieldNames.length) {
      fieldValueMap =
        (await this.#getOne(schemaName, name, nonTableFieldNames)) ?? {};
    }

    if (tableFields.length) {
      await this.#loadChildren(name, fieldValueMap, tableFields, schemaName);
    }
    return fieldValueMap;
  }

  async getAll(
    schemaName: string,
    options: GetAllOptions = {}
  ): Promise<FieldValueMap[]> {
    const schema = this.schemaMap[schemaName] as Schema;
    if (schema === undefined) {
      throw new NotFoundError(`schema ${schemaName} not found`);
    }

    const hasCreated = !!schema.fields.find((f) => f.fieldname === 'created');

    const {
      fields = ['name'],
      filters,
      offset,
      limit,
      groupBy,
      orderBy = hasCreated ? 'created' : undefined,
      order = 'desc',
    } = options;

    return (await this.#getQueryBuilder(
      schemaName,
      typeof fields === 'string' ? [fields] : fields,
      filters ?? {},
      {
        offset,
        limit,
        groupBy,
        orderBy,
        order,
      }
    )) as FieldValueMap[];
  }

  async deleteAll(schemaName: string, filters: QueryFilter): Promise<number> {
    this.#writableSchema(schemaName);
    return this.#transaction(async (db, trx) => {
      const builder = db.readTable(schemaName);
      db.applyFiltersToBuilder(builder, filters, schemaName);
      const rows = (await builder.select('name')) as { name: string }[];
      for (const { name } of rows) {
        await db.#write(trx, schemaName, 'delete', { name });
      }
      return rows.length;
    });
  }

  async getSingleValues(
    ...fieldnames: ({ fieldname: string; parent?: string } | string)[]
  ): Promise<SingleValue<RawValue>> {
    const fieldnameList = fieldnames.map((fieldname) => {
      if (typeof fieldname === 'string') {
        return { fieldname };
      }
      return fieldname;
    });

    let builder = this.knex!('SingleValue');
    builder = builder.where(fieldnameList[0]);

    fieldnameList.slice(1).forEach(({ fieldname, parent }) => {
      if (typeof parent === 'undefined') {
        builder = builder.orWhere({ fieldname });
      } else {
        builder = builder.orWhere({ fieldname, parent });
      }
    });

    let values: { fieldname: string; parent: string; value: RawValue }[] = [];
    try {
      values = await builder.select('fieldname', 'value', 'parent');
    } catch (err) {
      if (getDbError(err as Error) === NotFoundError) {
        return [];
      }

      throw err;
    }

    return values;
  }

  async rename(schemaName: string, oldName: string, newName: string) {
    await this.#transaction((db, trx) =>
      db.#write(trx, schemaName, 'rename', { name: oldName }, newName)
    );
  }

  async update(schemaName: string, values: FieldValueMap) {
    await this.#transaction((db, trx) =>
      db.#write(trx, schemaName, 'update', values)
    );
  }

  async delete(schemaName: string, name: string) {
    await this.#transaction((db, trx) =>
      db.#write(trx, schemaName, 'delete', { name })
    );
  }

  #writableSchema(schemaName: string) {
    const schema = this.schemaMap[schemaName];
    if (
      !schema ||
      schema.name !== schemaName ||
      ['AuditLog', 'SingleValue'].includes(schemaName)
    ) {
      throw new ValueError(`Cannot write directly to ${schemaName}`);
    }
    return schema;
  }

  async #snapshot(schema: Schema, name: string): Promise<FieldValueMap | null> {
    if (schema.isSingle) {
      return this.#getSingle(schema.name);
    }
    const row = await this.#getOne(schema.name, name, ['*']);
    if (!row) {
      return null;
    }
    await this.#loadChildren(
      name,
      row,
      this.#getTableFields(schema.name),
      schema.name
    );
    return row;
  }

  async #write(
    trx: Knex.Transaction,
    schemaName: string,
    operation: 'insert' | 'update' | 'delete' | 'rename',
    values: FieldValueMap,
    newName?: string
  ) {
    const schema = this.#writableSchema(schemaName);
    if (operation === 'insert' && !schema.isSingle) {
      values.name ||= getRandomString();
    }
    const name = schema.isSingle ? schemaName : (values.name as string);
    if (!name) {
      throw new ValueError('name is mandatory');
    }
    let owner = schema;
    let docName = name;
    if (schema.isChild) {
      const child =
        operation === 'insert'
          ? values
          : await this.#getOne(schemaName, name, ['*']);
      if (!child) {
        return;
      }
      owner = this.#writableSchema(child.parentSchemaName as string);
      docName = child.parent as string;
      const field = this.#getTableFields(owner.name).find(
        (f) => f.fieldname === child.parentFieldname && f.target === schemaName
      );
      if (
        !field ||
        ['parent', 'parentSchemaName', 'parentFieldname'].some(
          (k) => values[k] !== undefined && values[k] !== child[k]
        )
      ) {
        throw new ValueError('Invalid child document owner');
      }
    }
    const before =
      operation === 'insert' && !schema.isSingle && !schema.isChild
        ? null
        : await this.#snapshot(owner, docName);
    if (schema.isChild && !before) {
      throw new ValueError('Missing parent document');
    }
    if (!before && operation !== 'insert') {
      return;
    }
    this.writeGuard?.({ schema, owner, operation, values, before });
    let action: AuditAction = schema.isChild ? 'update' : operation;
    let inserted: FieldValueMap | undefined;
    if (owner.isSubmittable && (before?.submitted || before?.cancelled)) {
      if (
        schema.isChild ||
        operation !== 'update' ||
        before.cancelled ||
        !(values.cancelled === true || values.cancelled === 1)
      ) {
        throw new ValueError('Posted documents are immutable');
      }
      // Model saves can send a complete document. Compare SQLite values after
      // affinity conversion, then persist only the cancellation flag.
      this.#validateCancellation(schema, before, values);
      await trx(schemaName).where({ name }).update({ cancelled: 1 });
      action = 'cancel';
    } else if (operation === 'rename') {
      if (schema.isSingle || !newName) {
        throw new ValueError('Invalid document rename');
      }
      await this.#renameDocument(trx, schema, name, newName, owner, docName);
      if (!schema.isChild) {
        docName = newName;
      }
    } else if (operation === 'delete') {
      if (schema.isSingle) {
        await this.#deleteSingle(schemaName, values.name as string);
      } else {
        await this.#deleteOne(schemaName, name);
        for (const field of this.#getTableFields(schemaName)) {
          await trx(field.target)
            .where(this.#childOwner(schemaName, name, field))
            .delete();
        }
      }
    } else {
      if (schema.isSingle) {
        await this.#updateSingleValues(schemaName, values);
      } else if (operation === 'insert') {
        [inserted] = await this.#insertOne(schemaName, values).returning<
          FieldValueMap[]
        >('*');
      } else {
        await this.#updateOne(schemaName, values);
      }
      await this.#insertOrUpdateChildren(
        schemaName,
        values,
        operation === 'update'
      );
    }
    if (unauditedTables.has(owner.name)) {
      return;
    }
    let after: FieldValueMap | null;
    if (inserted && !schema.isChild) {
      after = inserted;
      await this.#loadChildren(
        name,
        after,
        this.#getTableFields(schemaName),
        schemaName
      );
    } else if (operation === 'delete' && !schema.isChild && !schema.isSingle) {
      after = null;
    } else {
      after = await this.#snapshot(owner, docName);
    }
    if (
      operation === 'update' &&
      !before?.submitted &&
      after?.submitted &&
      !schema.isChild
    ) {
      action = 'submit';
    }
    await appendAuditLog(
      trx,
      owner.name,
      docName,
      action,
      this.#auditValues(owner, before),
      this.#auditValues(owner, after)
    );
  }

  #auditValues(schema: Schema, row: FieldValueMap | null) {
    if (!row) {
      return null;
    }
    for (const field of schema.fields) {
      if (
        ['Secret', 'Password'].includes(field.fieldtype) &&
        row[field.fieldname] != null
      ) {
        row[field.fieldname] = '[redacted]';
      }
      if (field.fieldtype === 'Table') {
        const children = row[field.fieldname] as FieldValueMap[] | undefined;
        children?.forEach((child) =>
          this.#auditValues(this.schemaMap[field.target]!, child)
        );
      }
    }
    return row;
  }

  #validateCancellation(
    schema: Schema,
    before: FieldValueMap,
    values: FieldValueMap
  ) {
    const matches = (row: FieldValueMap, input: FieldValueMap): boolean =>
      Object.entries(input).every(([key, value]) => {
        if (value === undefined) {
          return true;
        }
        if (Array.isArray(value)) {
          const children = row[key] as FieldValueMap[] | undefined;
          return (
            children?.length === value.length &&
            value.every((v, i) => matches(children[i], v))
          );
        }
        return isEqual(
          row[key],
          typeof value === 'boolean' ? Number(value) : value
        );
      });
    const submittedValues = { ...values };
    delete submittedValues.cancelled;
    delete submittedValues.modified;
    delete submittedValues.modifiedBy;
    if (!schema.isSubmittable || !matches(before, submittedValues)) {
      throw new ValueError(
        'Only cancellation is permitted on a posted document'
      );
    }
  }

  #childOwner(schemaName: string, name: string, field: TargetField) {
    return {
      parent: name,
      parentSchemaName: schemaName,
      parentFieldname: field.fieldname,
    };
  }

  async #renameDocument(
    trx: Knex.Transaction,
    schema: Schema,
    oldName: string,
    newName: string,
    owner: Schema,
    ownerName: string
  ) {
    // SQLite cascades Link columns itself. Capture each affected document
    // before the rename, including owners of any referenced child rows.
    const references = new Map<
      string,
      { schema: Schema; name: string; before: FieldValueMap }
    >();
    for (const other of Object.values(this.schemaMap)) {
      if (!other || other.isSingle) {
        continue;
      }
      const links = other.fields.filter(
        (f) => f.fieldtype === 'Link' && f.target === schema.name && !f.computed
      );
      if (!links.length) {
        continue;
      }
      const query = trx<FieldValueMap>(other.name).select(
        other.isChild ? ['parent', 'parentSchemaName'] : ['name']
      );
      for (const link of links) {
        void query.orWhere(link.fieldname, oldName);
      }
      for (const row of await query.distinct()) {
        const parent = other.isChild
          ? this.#writableSchema(row.parentSchemaName as string)
          : other;
        const name = (other.isChild ? row.parent : row.name) as string;
        const key = JSON.stringify([parent.name, name]);
        if ((parent === owner && name === ownerName) || references.has(key)) {
          continue;
        }
        const before = await this.#snapshot(parent, name);
        if (
          !before ||
          (parent.isSubmittable && (before.submitted || before.cancelled))
        ) {
          throw new ValueError(
            `Cannot rename ${oldName}; referenced by ${parent.name} ${name}`
          );
        }
        references.set(key, { schema: parent, name, before });
      }
    }

    await trx(schema.name).where({ name: oldName }).update({ name: newName });
    for (const field of this.#getTableFields(schema.name)) {
      await trx(field.target)
        .where(this.#childOwner(schema.name, oldName, field))
        .update({ parent: newName });
    }
    for (const { schema: parent, name, before } of references.values()) {
      if (!unauditedTables.has(parent.name)) {
        const after = await this.#snapshot(parent, name);
        await appendAuditLog(
          trx,
          parent.name,
          name,
          'update',
          this.#auditValues(parent, before),
          this.#auditValues(parent, after)
        );
      }
    }
  }

  async updateVoucherState(
    schemaName: string,
    name: string,
    values: FieldValueMap,
    items: { name: string; stockNotTransferred: number }[] = []
  ) {
    await this.#transaction(async (db, trx) => {
      const schema = db.#writableSchema(schemaName);
      const before = await db.#snapshot(schema, name);
      if (!schema.isSubmittable || !before?.submitted) {
        throw new ValueError('Operational state requires a posted voucher');
      }
      // Cancelling an invoice cancels its payments after the voucher is
      // frozen. Their reversals can still settle its outstanding balance.
      if (
        before.cancelled &&
        (items.length ||
          Object.keys(values).some((key) => key !== 'outstandingAmount'))
      ) {
        throw new ValueError(
          'Only payment reversals can change cancelled voucher state'
        );
      }
      await writeVoucherState(trx, schema, name, values);
      const field = db
        .#getTableFields(schemaName)
        .find((f) => f.fieldname === 'items');
      for (const item of items) {
        if (
          !field ||
          !(before.items as FieldValueMap[]).some(
            (row) => row.name === item.name
          )
        ) {
          throw new ValueError('Invalid voucher item');
        }
        await writeVoucherState(trx, db.schemaMap[field.target]!, item.name, {
          stockNotTransferred: item.stockNotTransferred,
        });
      }
      const after = await db.#snapshot(schema, name);
      await appendAuditLog(
        trx,
        schemaName,
        name,
        'update',
        db.#auditValues(schema, before),
        db.#auditValues(schema, after)
      );
    });
  }

  async #tableExists(schemaName: string): Promise<boolean> {
    return await this.knex!.schema.hasTable(schemaName);
  }

  async #singleExists(singleSchemaName: string): Promise<boolean> {
    const res = await this.knex!('SingleValue')
      .count('parent as count')
      .where('parent', singleSchemaName)
      .first();
    if (typeof res?.count === 'number') {
      return res.count > 0;
    }

    return false;
  }

  async #dropColumns(schemaName: string, targetColumns: string[]) {
    await this.knex!.schema.table(schemaName, (table) => {
      table.dropColumns(...targetColumns);
    });
  }

  async #getTableColumns(schemaName: string): Promise<string[]> {
    const info: FieldValueMap[] = await this.knex!.raw(
      `PRAGMA table_info(${schemaName})`
    );
    return info.map((d) => d.name as string);
  }

  async #getForeignKeys(schemaName: string): Promise<string[]> {
    const foreignKeyList: FieldValueMap[] = await this.knex!.raw(
      `PRAGMA foreign_key_list(${schemaName})`
    );
    return foreignKeyList.map((d) => d.from as string);
  }

  #getQueryBuilder(
    schemaName: string,
    fields: string[],
    filters: QueryFilter,
    options: GetQueryBuilderOptions
  ): Knex.QueryBuilder {
    /* eslint-disable @typescript-eslint/no-floating-promises */
    const builder = this.readTable(schemaName).select(fields);

    this.applyFiltersToBuilder(builder, filters, schemaName);

    const { orderBy, groupBy, order } = options;
    if (Array.isArray(orderBy)) {
      builder.orderBy(orderBy.map((column) => ({ column, order })));
    }

    if (typeof orderBy === 'string') {
      builder.orderBy(orderBy, order);
    }

    if (Array.isArray(groupBy)) {
      builder.groupBy(...groupBy);
    }

    if (typeof groupBy === 'string') {
      builder.groupBy(groupBy);
    }

    if (options.offset) {
      builder.offset(options.offset);
    }

    if (options.limit) {
      builder.limit(options.limit);
    }

    return builder;
  }

  applyFiltersToBuilder(
    builder: Knex.QueryBuilder,
    filters: QueryFilter,
    schemaName: string
  ) {
    // {"status": "Open"} => `status = "Open"`

    // {"status": "Open", "name": ["like", "apple%"]}
    // => `status="Open" and name like "apple%"

    // {"date": [">=", "2017-09-09", "<=", "2017-11-01"]}
    // => `date >= 2017-09-09 and date <= 2017-11-01`

    const filtersArray = this.#getFiltersArray(filters).flatMap((filter) =>
      this.#expandDayFilter(filter, schemaName)
    );
    for (let i = 0; i < filtersArray.length; i++) {
      const filter = filtersArray[i];
      const field = filter[0] as string;
      const operator = filter[1];
      const comparisonValue = filter[2];
      const type = i === 0 ? 'where' : 'andWhere';

      if (operator === '=') {
        builder[type](field, comparisonValue as string);
      } else if (
        operator === 'in' &&
        (comparisonValue as (string | null)[]).includes(null)
      ) {
        const nonNulls = (comparisonValue as (string | null)[]).filter(
          Boolean
        ) as string[];
        builder[type](field, operator, nonNulls).orWhere(field, null);
      } else {
        builder[type](field, operator as string, comparisonValue as string);
      }
    }
  }

  /**
   * A day (`YYYY-MM-DD`) compared with a Datetime column means that whole
   * day on this computer's clock: "<= 31 March" includes the evening of the
   * 31st, and "< 1 April" leaves out midnight of the 1st, though both are
   * stored in UTC.
   */
  #expandDayFilter(filter: FilterTuple, schemaName: string): FilterTuple[] {
    const [fieldname, operator, value] = filter;
    if (
      !isDateOnly(value) ||
      !['=', '<', '<=', '>', '>='].includes(String(operator)) ||
      !this.schemaMap[schemaName]?.fields.some(
        (f) => f.fieldname === fieldname && f.fieldtype === 'Datetime'
      )
    ) {
      return [filter];
    }

    const start = dayStart(value);
    const end = dayStart(dayAfter(value));
    switch (operator) {
      case '<':
        return [[fieldname, '<', start]];
      case '<=':
        return [[fieldname, '<', end]];
      case '>':
        return [[fieldname, '>=', end]];
      case '>=':
        return [[fieldname, '>=', start]];
      default:
        return [
          [fieldname, '>=', start],
          [fieldname, '<', end],
        ];
    }
  }

  #getFiltersArray(filters: QueryFilter): FilterTuple[] {
    const filtersArray: FilterTuple[] = [];
    for (const field in filters) {
      const value = filters[field];

      let operator: string | number = '=';
      let comparisonValue = value as string | number | (string | number)[];

      if (Array.isArray(value)) {
        operator = (value[0] as string).toLowerCase();
        comparisonValue = value[1] as string | number | (string | number)[];

        if (operator === 'includes') {
          operator = 'like';
        }

        if (
          operator === 'like' &&
          typeof comparisonValue === 'string' &&
          !comparisonValue.includes('%')
        ) {
          comparisonValue = `%${comparisonValue}%`;
        }
      }

      filtersArray.push([field, operator, comparisonValue]);

      if (Array.isArray(value) && value.length > 2) {
        // multiple conditions
        const operator = value[2];
        const comparisonValue = value[3];
        filtersArray.push([field, operator, comparisonValue]);
      }
    }

    return filtersArray;
  }

  async #getColumnDiff(schemaName: string): Promise<ColumnDiff> {
    const tableColumns = await this.#getTableColumns(schemaName);
    const validFields = this.schemaMap[schemaName]!.fields.filter(
      (f) => !f.computed
    );
    const diff: ColumnDiff = { added: [], removed: [] };

    for (const field of validFields) {
      const hasDbType = this.typeMap.hasOwnProperty(field.fieldtype);
      if (!tableColumns.includes(field.fieldname) && hasDbType) {
        diff.added.push(field);
      }
    }

    const validFieldNames = validFields.map((field) => field.fieldname);
    for (const column of tableColumns) {
      if (!validFieldNames.includes(column)) {
        diff.removed.push(column);
      }
    }

    return diff;
  }

  async #getNewForeignKeys(schemaName: string): Promise<Field[]> {
    const foreignKeys = await this.#getForeignKeys(schemaName);
    const newForeignKeys: Field[] = [];
    const schema = this.schemaMap[schemaName] as Schema;
    for (const field of schema.fields) {
      if (
        field.fieldtype === 'Link' &&
        !foreignKeys.includes(field.fieldname)
      ) {
        newForeignKeys.push(field);
      }
    }
    return newForeignKeys;
  }

  #buildColumnForTable(table: Knex.AlterTableBuilder, field: Field) {
    if (field.fieldtype === FieldTypeEnum.Table) {
      // In case columnType is "Table"
      // childTable links are handled using the childTable's "parent" field
      return;
    }

    const columnType = this.typeMap[field.fieldtype];
    if (!columnType) {
      return;
    }

    const column = table[columnType](
      field.fieldname
    ) as Knex.SqlLiteColumnBuilder;

    // primary key
    if (field.fieldname === 'name') {
      column.primary();
    }

    // iefault value
    if (field.default !== undefined) {
      column.defaultTo(field.default);
    }

    // required
    if (field.required) {
      column.notNullable();
    }

    // link
    if (field.fieldtype === FieldTypeEnum.Link && field.target) {
      const targetSchemaName = field.target;
      const schema = this.schemaMap[targetSchemaName] as Schema;
      table
        .foreign(field.fieldname)
        .references('name')
        .inTable(schema.name)
        .onUpdate('CASCADE')
        .onDelete('RESTRICT');
    }
  }

  async #alterTable({ schemaName, diff, newForeignKeys }: AlterConfig) {
    await this.knex!.schema.table(schemaName, (table) => {
      if (!diff.added.length) {
        return;
      }

      for (const field of diff.added) {
        this.#buildColumnForTable(table, field);
      }
    });

    if (diff.removed.length) {
      await this.#dropColumns(schemaName, diff.removed);
    }

    if (newForeignKeys.length) {
      await this.#addForeignKeys(schemaName);
    }
  }

  async #createTable(
    schemaName: string,
    tableName = schemaName,
    db = this.knex!
  ) {
    const fields = this.schemaMap[schemaName]!.fields.filter(
      (f) => !f.computed
    );
    await db.schema.createTable(tableName, (table) => {
      for (const field of fields) {
        this.#buildColumnForTable(table, field);
      }
    });
  }

  async #getNonExtantSingleValues(singleSchemaName: string) {
    const existingFields = (
      (await this.knex!('SingleValue')
        .where({ parent: singleSchemaName })
        .select('fieldname')) as { fieldname: string }[]
    ).map(({ fieldname }) => fieldname);

    const nonExtant: NonExtantConfig['nonExtant'] = [];
    const fields = this.schemaMap[singleSchemaName]?.fields ?? [];
    for (const { fieldname, default: value } of fields) {
      if (existingFields.includes(fieldname) || value === undefined) {
        continue;
      }

      nonExtant.push({ fieldname, value });
    }

    return nonExtant;
  }

  async #deleteOne(schemaName: string, name: string) {
    return await this.knex!(schemaName).where('name', name).delete();
  }

  async #deleteSingle(schemaName: string, fieldname: string) {
    return await this.knex!('SingleValue')
      .where({ parent: schemaName, fieldname })
      .delete();
  }

  #prepareChild(
    parentSchemaName: string,
    parentName: string,
    child: FieldValueMap,
    field: Field,
    idx: number
  ) {
    if (!child.name) {
      child.name ??= getRandomString();
    }
    child.parent = parentName;
    child.parentSchemaName = parentSchemaName;
    child.parentFieldname = field.fieldname;
    child.idx ??= idx;
  }

  async #addForeignKeys(schemaName: string) {
    const knex = this.knex!;
    const client = knex.client as Knex.Client;
    const replacement = `__${schemaName}`;
    const connection: unknown = await client.acquireConnection();
    try {
      await knex.raw('PRAGMA foreign_keys=OFF').connection(connection);
      await knex.transaction(
        async (trx) => {
          await trx.schema.dropTableIfExists(replacement);
          await this.#createTable(schemaName, replacement, trx);
          // Copy inside SQLite so legacy INTEGER money never passes through a
          // JavaScript number on the way to a Currency (TEXT) column.
          const columns = Object.keys(await trx(replacement).columnInfo());
          await trx.raw('insert into ?? (??) select ?? from ??', [
            replacement,
            columns,
            columns,
            schemaName,
          ]);
          await trx.schema.dropTable(schemaName);
          await trx.schema.renameTable(replacement, schemaName);
        },
        { connection }
      );
    } finally {
      try {
        await knex.raw('PRAGMA foreign_keys=ON').connection(connection);
      } finally {
        await client.releaseConnection(connection);
      }
    }
  }

  async #loadChildren(
    parentName: string,
    fieldValueMap: FieldValueMap,
    tableFields: TargetField[],
    parentSchemaName: string
  ) {
    for (const field of tableFields) {
      fieldValueMap[field.fieldname] = await this.getAll(field.target, {
        fields: ['*'],
        filters: this.#childOwner(parentSchemaName, parentName, field),
        orderBy: ['idx', 'name'],
        order: 'asc',
      });
    }
  }

  async #getOne(schemaName: string, name: string, fields: string[]) {
    const fieldValueMap = (await this.readTable(schemaName)
      .select(fields)
      .where('name', name)
      .first()) as FieldValueMap;
    return fieldValueMap;
  }

  async #getSingle(schemaName: string): Promise<FieldValueMap> {
    const values = await this.getAll('SingleValue', {
      fields: ['fieldname', 'value'],
      filters: { parent: schemaName },
      orderBy: 'fieldname',
      order: 'asc',
    });

    const fieldValueMap = getValueMapFromList(
      values,
      'fieldname',
      'value'
    ) as FieldValueMap;
    const tableFields: TargetField[] = this.#getTableFields(schemaName);
    if (tableFields.length) {
      await this.#loadChildren(
        schemaName,
        fieldValueMap,
        tableFields,
        schemaName
      );
    }

    return fieldValueMap;
  }

  #insertOne(schemaName: string, fieldValueMap: FieldValueMap) {
    if (!fieldValueMap.name) {
      fieldValueMap.name = getRandomString();
    }

    // Column fields
    const fields = this.schemaMap[schemaName]!.fields.filter(
      (f) => f.fieldtype !== FieldTypeEnum.Table && !f.computed
    );

    const validMap: FieldValueMap = {};
    for (const { fieldname } of fields) {
      validMap[fieldname] = fieldValueMap[fieldname];
    }

    return this.knex!(schemaName).insert(validMap);
  }

  async #updateSingleValues(
    singleSchemaName: string,
    fieldValueMap: FieldValueMap
  ) {
    const fields = this.schemaMap[singleSchemaName]!.fields.filter(
      (f) => !f.computed && f.fieldtype !== 'Table'
    );
    for (const field of fields) {
      const value = fieldValueMap[field.fieldname] as RawValue | undefined;
      if (value === undefined) {
        continue;
      }

      await this.#updateSingleValue(singleSchemaName, field.fieldname, value);
    }
  }

  async #updateSingleValue(
    singleSchemaName: string,
    fieldname: string,
    value: RawValue
  ) {
    const updateKey = {
      parent: singleSchemaName,
      fieldname,
    };

    // A cleared value is stored as no row: the column does not take null.
    if (value === null) {
      await this.knex!('SingleValue').where(updateKey).delete();
      return;
    }

    const names = (await this.knex!('SingleValue')
      .select('name')
      .where(updateKey)) as { name: string }[];

    if (!names?.length) {
      await this.#insertSingleValue(singleSchemaName, fieldname, value);
    } else {
      return await this.knex!('SingleValue').where(updateKey).update({
        value,
        modifiedBy: SYSTEM,
        modified: new Date().toISOString(),
      });
    }
  }

  async #insertSingleValue(
    singleSchemaName: string,
    fieldname: string,
    value: RawValue
  ) {
    const updateMap = getDefaultMetaFieldValueMap();
    const fieldValueMap: FieldValueMap = Object.assign({}, updateMap, {
      parent: singleSchemaName,
      fieldname,
      value,
      name: getRandomString(),
    });
    return await this.knex!('SingleValue').insert(fieldValueMap);
  }

  async #getSinglesUpdateList() {
    const update: string[] = [];
    const updateNonExtant: NonExtantConfig[] = [];
    for (const [schemaName, schema] of Object.entries(this.schemaMap)) {
      if (!schema || !schema.isSingle) {
        continue;
      }

      const exists = await this.#singleExists(schemaName);
      if (!exists && schema.fields.some((f) => f.default !== undefined)) {
        update.push(schemaName);
      }

      if (!exists) {
        continue;
      }

      const nonExtant = await this.#getNonExtantSingleValues(schemaName);
      if (nonExtant.length) {
        updateNonExtant.push({
          schemaName,
          nonExtant,
        });
      }
    }

    return { update, updateNonExtant };
  }

  async #initializeSingles({ update, updateNonExtant }: UpdateSinglesConfig) {
    for (const config of updateNonExtant) {
      await this.#updateNonExtantSingleValues(config);
    }

    for (const schemaName of update) {
      const fields = this.schemaMap[schemaName]!.fields;
      const defaultValues: FieldValueMap = fields.reduce((acc, f) => {
        if (f.default !== undefined) {
          acc[f.fieldname] = f.default;
        }

        return acc;
      }, {} as FieldValueMap);

      await this.insert(schemaName, defaultValues);
    }
  }

  async #updateNonExtantSingleValues({
    schemaName,
    nonExtant,
  }: NonExtantConfig) {
    await this.update(
      schemaName,
      Object.fromEntries(
        nonExtant.map(({ fieldname, value }) => [fieldname, value])
      )
    );
  }

  async #updateOne(schemaName: string, fieldValueMap: FieldValueMap) {
    const updateMap: FieldValueMap = {};
    const schema = this.schemaMap[schemaName] as Schema;
    for (const { fieldname, fieldtype, computed } of schema.fields) {
      if (
        fieldname !== 'name' &&
        fieldtype !== FieldTypeEnum.Table &&
        !computed &&
        fieldValueMap[fieldname] !== undefined
      ) {
        updateMap[fieldname] = fieldValueMap[fieldname];
      }
    }

    if (Object.keys(updateMap).length === 0) {
      return;
    }

    return await this.knex!(schemaName)
      .where('name', fieldValueMap.name as string)
      .update(updateMap);
  }

  async #insertOrUpdateChildren(
    schemaName: string,
    fieldValueMap: FieldValueMap,
    isUpdate: boolean
  ) {
    let parentName = fieldValueMap.name as string;
    if (this.schemaMap[schemaName]?.isSingle) {
      parentName = schemaName;
    }

    const tableFields = this.#getTableFields(schemaName);

    for (const field of tableFields) {
      const added: string[] = [];

      const tableFieldValue = fieldValueMap[field.fieldname] as
        | FieldValueMap[]
        | undefined
        | null;
      if (getIsNullOrUndef(tableFieldValue)) {
        continue;
      }

      if (!this.#writableSchema(field.target).isChild) {
        throw new ValueError(`Invalid child table ${field.target}`);
      }

      for (const child of tableFieldValue) {
        this.#prepareChild(schemaName, parentName, child, field, added.length);

        const existing =
          isUpdate &&
          (await this.knex!<FieldValueMap>(field.target)
            .where({ name: child.name })
            .first('parent', 'parentSchemaName', 'parentFieldname'));
        if (existing) {
          const expected = this.#childOwner(schemaName, parentName, field);
          if (!isEqual(existing, expected)) {
            throw new ValueError('Child document belongs to another parent');
          }
          await this.#updateOne(field.target, child);
        } else {
          await this.#insertOne(field.target, child);
        }

        added.push(child.name as string);
      }

      if (isUpdate) {
        await this.knex!(field.target)
          .where(this.#childOwner(schemaName, parentName, field))
          .whereNotIn('name', added)
          .delete();
      }
    }
  }

  #getTableFields(schemaName: string): TargetField[] {
    return this.schemaMap[schemaName]!.fields.filter(
      (f) => f.fieldtype === FieldTypeEnum.Table
    ) as TargetField[];
  }
}
