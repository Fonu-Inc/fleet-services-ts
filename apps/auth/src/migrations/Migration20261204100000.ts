import { Migration } from '@mikro-orm/migrations';

export class Migration20261204100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists device_partners (
      id uuid primary key,
      user_id varchar(64) null unique,
      company_name varchar(160) not null,
      contact_name varchar(120) not null,
      email varchar(254) not null unique,
      phone_number varchar(20) not null,
      status varchar(16) not null default 'invited',
      profile jsonb not null default '{}',
      branding jsonb null,
      invited_by varchar(64) null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now())`);

    this.addSql('alter table installers add column if not exists partner_id uuid null references device_partners(id)');
    this.addSql('create index if not exists installers_partner_id_idx on installers (partner_id)');
    this.addSql('alter table installation_orders add column if not exists partner_id uuid null references device_partners(id)');
    this.addSql('create index if not exists installation_orders_partner_id_idx on installation_orders (partner_id)');

    this.addSql(`create table if not exists kyc_records (
      subject_type varchar(16) not null,
      subject_id varchar(64) not null,
      status varchar(16) not null default 'not_started',
      fields jsonb not null default '{}',
      documents jsonb not null default '{}',
      submitted_at timestamptz null,
      verified_at timestamptz null,
      decision_reason text null,
      updated_at timestamptz not null default now(),
      primary key (subject_type, subject_id))`);

    this.addSql(`create table if not exists device_partner_models (
      id uuid primary key,
      partner_id uuid not null references device_partners(id),
      catalog_id uuid null,
      brand varchar(64) not null,
      manufacturer varchar(64) not null,
      model varchar(64) not null,
      device_type varchar(80) not null,
      features jsonb not null default '[]',
      photo_keys jsonb not null default '[]',
      wiring_notes text null,
      commands jsonb not null default '[]',
      setup_sequence jsonb not null default '[]',
      status varchar(16) not null default 'waiting',
      rejection_reason varchar(500) null,
      reviewed_by varchar(64) null,
      reviewed_at timestamptz null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now())`);
    this.addSql(`create unique index if not exists device_partner_models_pair_idx
      on device_partner_models (partner_id, lower(manufacturer), lower(model))`);
    this.addSql('create index if not exists device_partner_models_status_idx on device_partner_models (status)');

    this.addSql(`create table if not exists device_partner_restocks (
      id uuid primary key,
      partner_id uuid not null references device_partners(id),
      partner_model_id uuid not null references device_partner_models(id),
      imei varchar(20) not null,
      sim_number varchar(20) not null,
      status varchar(16) not null default 'pending',
      rejection_reason varchar(500) null,
      reviewed_by varchar(64) null,
      reviewed_at timestamptz null,
      created_at timestamptz not null default now())`);
    this.addSql(`create unique index if not exists device_partner_restocks_imei_idx
      on device_partner_restocks (imei) where status <> 'rejected'`);
    this.addSql('create index if not exists device_partner_restocks_partner_idx on device_partner_restocks (partner_id, status)');
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists device_partner_restocks');
    this.addSql('drop table if exists device_partner_models');
    this.addSql('drop table if exists kyc_records');
    this.addSql('alter table installation_orders drop column if exists partner_id');
    this.addSql('alter table installers drop column if exists partner_id');
    this.addSql('drop table if exists device_partners');
  }
}
