import { Inject, Injectable } from '@nestjs/common';
import { ACTIVE_JOB_STATUSES } from '@auth/installation/domain/installation-order';
import { DeviceStockWaitlistRepository, type StockJobNotice } from './device-stock-waitlist.repository';

/** Outbox of stock offer emails and stock installation job notices. */
@Injectable()
export class DeviceStockNoticeRepository {
  constructor(@Inject(DeviceStockWaitlistRepository) private readonly stock: DeviceStockWaitlistRepository) {}

  /** Stock jobs whose current assignment has not been announced by email or SMS yet. */
  stockJobNotices() {
    return this.stock.atomic(tx => tx.execute<StockJobNotice[]>(`select j.id, j.installer_id, j.order_number, j.scheduled_date, j.time_slot, j.address_line, j.city, j.state, i.email, i.phone_number,
      j.stock_email_notice_key, j.stock_sms_notice_key, n.notice_key
      from installation_orders j join installers i on i.id = j.installer_id
      cross join lateral (select j.installer_id || ':' || extract(epoch from j.assigned_at)::text notice_key) n
      where j.stock_offer_id is not null and j.status in (?) and j.assigned_at is not null
        and (j.stock_email_notice_key is distinct from n.notice_key or j.stock_sms_notice_key is distinct from n.notice_key)
      order by j.updated_at, j.id limit 30`, [[...ACTIVE_JOB_STATUSES]]));
  }
  /** Only while the job still has the assignment the notice was about. */
  async markStockJobNotice(jobId: string, column: 'stock_email_notice_key' | 'stock_sms_notice_key', noticeKey: string) {
    await this.stock.atomic(tx => tx.execute(`update installation_orders set ${column} = ?
      where id = ? and installer_id || ':' || extract(epoch from assigned_at)::text = ?`, [noticeKey, jobId, noticeKey]));
  }
  /** Pending emails, and failed ones whose exponential backoff has passed, for requests still opted in. */
  dueStockEmails() {
    return this.stock.atomic(tx => tx.execute<{ id: string; request_id: string; offer_id: string | null }[]>(`select e.id,e.request_id,e.offer_id
      from device_stock_email e join device_stock_waitlist r on r.id=e.request_id
      left join device_stock_offers o on o.id=e.offer_id where (e.state='Pending' or (e.state='Failed' and e.attempts < 5
        and e.updated_at < now() - (interval '1 minute' * power(2, e.attempts)))) and r.opted_out_at is null
      and (e.offer_id is null or o.state='held') order by e.updated_at,e.id limit 30`));
  }
  async markStockEmailSent(id: string) {
    await this.stock.atomic(tx => tx.execute("update device_stock_email set state='Sent',sent_at=now(),attempts=attempts+1,last_error=null,updated_at=now() where id=?", [id]));
  }
  async markStockEmailFailed(id: string, error: string) {
    await this.stock.atomic(tx => tx.execute("update device_stock_email set state='Failed',last_error=?,attempts=attempts+1,updated_at=now() where id=?", [error.slice(0, 500), id]));
  }
}
