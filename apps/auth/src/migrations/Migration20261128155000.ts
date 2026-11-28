import { Migration } from '@mikro-orm/migrations';

/** One catalog entry per manufacturer/model pair regardless of casing or surrounding spaces. */
export class Migration20261128155000 extends Migration {
  override async up(): Promise<void> {
    // Existing collisions fail the migration instead of silently merging referenced catalog rows.
    this.addSql(`create unique index system_device_models_normalized_pair_unique
      on system_device_models (lower(btrim(manufacturer)), lower(btrim(model)));`);
  }

  override async down(): Promise<void> {
    this.addSql('drop index system_device_models_normalized_pair_unique;');
  }
}
