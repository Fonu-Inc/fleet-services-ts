import { freePlatformStockSql } from './free-platform-stock.sql';

export const ROWS = `select r.*, m.manufacturer, m.model,
  coalesce(q.offered,0)::int as offered, coalesce(q.paid,0)::int as paid,
  coalesce(q.assigned,0)::int as assigned, coalesce(q.ready,0)::int as ready, coalesce(q.fallback_ready,0)::int as fallback_ready, coalesce(repl.quantity,0)::int as replaced,
  case when r.opted_out_at is null then greatest(r.requested - coalesce(q.offered,0) - coalesce(q.paid,0) - coalesce(repl.quantity,0),0)::int else 0 end as waiting,
  (select case when bool_or(e.state = 'Failed') then 'Failed' when bool_or(e.state = 'Pending') then 'Pending' when bool_or(e.state = 'Queued') then 'Queued' else min(e.state) end
    from device_stock_email e left join device_stock_offers o on o.id=e.offer_id where e.request_id=r.id and coalesce(o.state,'held')<>'cancelled') as email_status,
  exists(select 1 from device_stock_offer_payments p join device_stock_offers o on o.id=p.offer_id
    where o.request_id=r.id and o.state='held' and p.state in ('starting','pending')) as payment_pending,
  (select coalesce(json_agg(json_build_object('id', x.id, 'companyName', x.company_name) order by x.company_name), '[]'::json)
    from (select distinct dp.id, dp.company_name from device_partner_models pm join device_partners dp on dp.id=pm.partner_id
      where pm.catalog_id::text=r.catalog_id and pm.status='approved') x) as partners,
  (select json_build_object('id', dp.id, 'companyName', dp.company_name)
    from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id and u.state in ('held','paid','assigned')
    join fleet_devices d on d.id=u.device_id join device_partner_restocks pr on pr.imei=d.imei and pr.status='approved'
    join device_partners dp on dp.id=pr.partner_id
    where o.request_id=r.id group by dp.id, dp.company_name order by count(*) desc, dp.id limit 1) as supplier
  from device_stock_waitlist r join system_device_models m on m.id=r.catalog_id
  left join lateral (select count(*) filter(where u.state='held') offered,
    count(*) filter(where u.state in ('paid','assigned')) paid,
    count(*) filter(where u.state='paid') ready,
    count(*) filter(where u.state='paid' and u.auto_assignment_failed_at is not null) fallback_ready, count(*) filter(where u.state='assigned') assigned
    from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id where o.request_id=r.id) q on true
  left join lateral (select count(*) quantity from device_stock_waitlist substitute
    join device_stock_offers o on o.request_id=substitute.id
    join device_stock_offer_units u on u.offer_id=o.id and u.state in ('held','paid','assigned')
    where substitute.replaces_request_id=r.id and (o.initial_checkout or substitute.application_id is null)) repl on true`;

/**
 * The free units a hold may take, best first: the ready partner (active, KYC
 * verified, model approved, a verified installer in the request's state) with
 * the most free units, then other ready partners, then unpartnered stock.
 */
export const HOLDABLE_IMEIS = `
      with place as (select p.state from fleet_device_setup_requests f join pickup_locations p on p.id = f.pickup_location_id
          where ? and f.id = ?
          union all select a.state from onboarding_applications a where a.id = ?),
        free as (select d.imei, d.created_at, r.partner_id from fleet_devices d
          left join device_partner_restocks r on r.imei = d.imei and r.status = 'approved'
          where ${freePlatformStockSql('d')} and lower(trim(d.manufacturer)) = lower(?) and lower(trim(d.model)) = lower(?)
            and exists(select 1 from system_device_models where id = ? and status = 'supported')),
        ready as (select p.id from device_partners p where p.status = 'active'
          and exists(select 1 from kyc_records k where k.subject_type = 'partner' and k.subject_id = p.id::text and k.status = 'verified')
          and exists(select 1 from device_partner_models m where m.partner_id = p.id and m.status = 'approved'
            and lower(m.manufacturer) = lower(?) and lower(m.model) = lower(?))
          and exists(select 1 from installers i join kyc_records k on k.subject_type = 'installer' and k.subject_id = i.id::text and k.status = 'verified'
            where i.partner_id = p.id and i.status = 'active'
              and (not exists(select 1 from place) or exists(select 1 from place, unnest(i.service_areas) a where lower(trim(a)) = lower(trim(place.state)))))),
        sized as (select f.partner_id, count(*) n from free f join ready on ready.id = f.partner_id group by f.partner_id)
      select f.imei from free f left join sized s on s.partner_id = f.partner_id
      where f.partner_id is null or s.partner_id is not null
      order by s.n desc nulls last, s.partner_id nulls last, f.created_at, f.imei limit ?`;
