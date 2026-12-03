import { Doc } from 'fyo/model/doc';

export class AuditLog extends Doc {
  // The log's schemaName field identifies the audited document. Doc.schemaName
  // identifies this model and is used by the database and document cache.
  private declare auditedSchemaName: string;

  override get schemaName() {
    return this.schema.name;
  }

  override set schemaName(value: string) {
    this.auditedSchemaName = value;
  }

  override get(key: string) {
    return key === 'schemaName' ? this.auditedSchemaName : super.get(key);
  }

  override get canEdit() {
    return false;
  }

  override get canSave() {
    return false;
  }

  override get canDelete() {
    return false;
  }
}
