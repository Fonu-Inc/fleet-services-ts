import { Migration } from "@mikro-orm/migrations";

/** The licence / certificate number printed on a compliance document. */
export class Migration20261209121000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_compliance_documents" add column if not exists "document_number" varchar(100) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_compliance_documents" drop column if exists "document_number";`);
  }
}
