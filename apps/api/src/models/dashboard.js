import {restricted,shipmentPredicate} from '../../../../packages/shared/src/location-scope.js';
import {businessDate} from '../../../../packages/shared/src/business-date.js';
import {getPresetStatus} from '../../../../packages/db/src/seed/preset-once.js';
import {countMissingBookingParties} from '../../../../packages/db/src/seed/sync-parties.js';

const fail=(status,message)=>Object.assign(Error(message),{status});

export function dashboard(db,employee,branch) {
  const isLocScoped=restricted(employee);
  const branches=employee.role==='owner'?db.prepare('SELECT id,name,code,active FROM branches ORDER BY name').all():db.prepare('SELECT id,name,code,active FROM branches WHERE id=?').all(employee.branch_id);
  if(branch&&!branches.some(b=>String(b.id)===branch))throw fail(403,'Branch not available.');
  const scope=branch?Number(branch):employee.branch_id;
  const selectedBranch=(employee.role==='owner'&&!branch)?null:branches.find(b=>Number(b.id)===scope)||null;
  const where=employee.role==='owner'&&!branch?'1=1':'c.branch_id=?';const filter=isLocScoped?shipmentPredicate(employee):{sql:where,args:where==='1=1'?[]:[scope]};const args=filter.args;
  const date=businessDate();
  const phase=`CASE WHEN c.status='Delivered' THEN 'Delivered'
    WHEN r.resolved_at IS NOT NULL AND r.resolved_received=0 THEN 'Exception closed'
    WHEN r.item_id IS NOT NULL AND (r.received_nag<c.nag OR r.damaged_nag>0) AND r.resolved_at IS NULL THEN 'Exception open'
    WHEN i.inscan_at IS NOT NULL THEN 'Pending delivery' ELSE c.status END`;
  const scoped=`SELECT c.*, ${phase} phase, d.consignor_id, d.payment_mode FROM consignments c LEFT JOIN booking_details d ON d.consignment_id=c.id LEFT JOIN manifest_items i ON i.consignment_id=c.id AND i.released=0 LEFT JOIN manifests m ON m.id=i.manifest_id LEFT JOIN shipment_receipts r ON r.item_id=i.id WHERE ${filter.sql}`;
  const rawTotals=db.prepare(`WITH scoped AS (${scoped}) SELECT COUNT(*) total,COALESCE(SUM(nag),0) nag,COALESCE(SUM(phase='In transit'),0) transit,COALESCE(SUM(phase='Pending delivery' OR phase='Exception open'),0) arrived,COALESCE(SUM(phase='Pending delivery'),0) pending,COALESCE(SUM(phase='Exception open'),0) exceptions,COALESCE(SUM(phase='Exception closed'),0) closed,COALESCE(SUM(phase='Delivered'),0) delivered FROM scoped`).get(...args);
  const liveTotals={
    total:Number(rawTotals?.total||0),nag:Number(rawTotals?.nag||0),transit:Number(rawTotals?.transit||0),
    arrived:Number(rawTotals?.arrived||0),pending:Number(rawTotals?.pending||0),exceptions:Number(rawTotals?.exceptions||0),
    closed:Number(rawTotals?.closed||0),delivered:Number(rawTotals?.delivered||0),
  };
  const liveTrendRows=db.prepare(`WITH scoped AS (${scoped}) SELECT booked_on day,COUNT(*) count FROM scoped WHERE booked_on BETWEEN date(?,'-6 days') AND ? GROUP BY booked_on ORDER BY booked_on`).all(...args,date,date);
  const liveRecentRows=db.prepare(`WITH scoped AS (${scoped}) SELECT s.bilty_no,s.destination,s.nag,s.phase status,s.booked_on,s.payment_mode payment_type,COALESCE(p.name,'') consignor FROM scoped s LEFT JOIN parties p ON p.id=s.consignor_id ORDER BY s.booked_on DESC,s.id DESC LIMIT 8`).all(...args);
  const livePayments=db.prepare(`WITH scoped AS (${scoped}) SELECT COALESCE(NULLIF(TRIM(payment_mode),''),'Legacy') label,COUNT(*) count,COALESCE(SUM(nag),0) nag FROM scoped GROUP BY COALESCE(NULLIF(TRIM(payment_mode),''),'Legacy')`).all(...args);

  // Merge seeded workbook_bookings for non-location-restricted users so Dashboard populates immediately after preset seed.
  let wbTotals={total:0,nag:0,pending:0,delivered:0};
  let wbTrendRows=[],wbRecentRows=[],wbPayments=[],trendDate=date,trendFallback=false;
  const workbookPreset=Boolean(getPresetStatus(db).preset);
  let wbWhere='1=1',wbArgs=[];
  if(!isLocScoped){

    if(selectedBranch){
      const bName=String(selectedBranch.name||'').trim().toUpperCase();
      wbWhere='UPPER(TRIM(source_station))=?';wbArgs=[bName];
    }
    wbWhere+=' AND NOT EXISTS (SELECT 1 FROM migration_booking_ids l WHERE l.source_booking_id=workbook_bookings.booking_id)';
    {
      const wt=db.prepare(`SELECT COUNT(*) total,COALESCE(SUM(nag),0) nag,SUM(CASE WHEN delivery_status='Delivered' THEN 1 ELSE 0 END) delivered,SUM(CASE WHEN delivery_status<>'Delivered' THEN 1 ELSE 0 END) pending,MAX(NULLIF(booking_date,'')) max_date FROM workbook_bookings WHERE ${wbWhere}`).get(...wbArgs);
      wbTotals={total:Number(wt?.total||0),nag:Number(wt?.nag||0),delivered:Number(wt?.delivered||0),pending:Number(wt?.pending||0)};
      if(wbTotals.total>0){
        wbTrendRows=db.prepare(`SELECT booking_date AS day,COUNT(*) count FROM workbook_bookings WHERE ${wbWhere} AND booking_date BETWEEN date(?,'-6 days') AND ? GROUP BY booking_date ORDER BY booking_date`).all(...wbArgs,date,date);
        const hasRecent=liveTrendRows.some(r=>Number(r.count)>0)||wbTrendRows.some(r=>Number(r.count)>0);
        if(!hasRecent&&wt?.max_date){
          trendDate=String(wt.max_date);trendFallback=true;
          wbTrendRows=db.prepare(`SELECT booking_date AS day,COUNT(*) count FROM workbook_bookings WHERE ${wbWhere} AND booking_date BETWEEN date(?,'-6 days') AND ? GROUP BY booking_date ORDER BY booking_date`).all(...wbArgs,trendDate,trendDate);
        }
        wbRecentRows=db.prepare(`SELECT bilty_no,destination,nag,delivery_status status,booking_date booked_on,payment_type,from_party consignor FROM workbook_bookings WHERE ${wbWhere} ORDER BY booking_date DESC, bilty_no DESC LIMIT 8`).all(...wbArgs);
        wbPayments=db.prepare(`SELECT COALESCE(NULLIF(UPPER(TRIM(payment_type)),''),'Unspecified') label,COUNT(*) count,COALESCE(SUM(nag),0) nag FROM workbook_bookings WHERE ${wbWhere} GROUP BY COALESCE(NULLIF(UPPER(TRIM(payment_type)),''),'Unspecified')`).all(...wbArgs);
      }
    }
  }

  const totals={
    total:liveTotals.total+wbTotals.total,
    nag:liveTotals.nag+wbTotals.nag,
    transit:liveTotals.transit,
    arrived:liveTotals.arrived+wbTotals.pending,
    pending:liveTotals.pending+wbTotals.pending,
    exceptions:liveTotals.exceptions,
    closed:liveTotals.closed,
    delivered:liveTotals.delivered+wbTotals.delivered,
    liveTotal:liveTotals.total,
    workbookTotal:wbTotals.total,
  };
  const trendMap=new Map();
  for(const r of [...liveTrendRows,...wbTrendRows]){if(!r.day)continue;trendMap.set(r.day,(trendMap.get(r.day)||0)+Number(r.count||0));}
  const trend=[...trendMap.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([day,count])=>({day,count}));

  const recent=[
    ...liveRecentRows.map(r=>({bilty_no:r.bilty_no,destination:r.destination,nag:Number(r.nag||0),status:r.status,booked_on:r.booked_on,payment_type:r.payment_type||'',consignor:r.consignor||'',source:'live'})),
    ...wbRecentRows.map(r=>({bilty_no:String(r.bilty_no),destination:r.destination,nag:Number(r.nag||0),status:r.status,booked_on:r.booked_on,payment_type:r.payment_type||'',consignor:r.consignor||'',source:'workbook'})),
  ].sort((a,b)=>String(b.booked_on||'').localeCompare(String(a.booked_on||''))||(a.source===b.source?0:a.source==='live'?-1:1)).slice(0,8);

  // Aggregate both sources before LIMIT. A party outside each source's top
  // twenty can still lead the combined rankings. Only fixed SQL fragments
  // enter the query, and branch/location values remain bound parameters.
  const includeWorkbook=!isLocScoped && wbTotals.total>0;
  const values=includeWorkbook ? [...args,...wbArgs] : args;
  const topConsignors=db.prepare(`WITH scoped AS (${scoped}), facts AS (
    SELECT UPPER(COALESCE(NULLIF(TRIM(p.name),''),'Unspecified')) AS name,
      s.nag, s.phase AS state FROM scoped s LEFT JOIN parties p ON p.id=s.consignor_id
    ${includeWorkbook ? `UNION ALL SELECT UPPER(TRIM(from_party)),nag,delivery_status
      FROM workbook_bookings WHERE ${wbWhere} AND TRIM(from_party)<>''` : ''}
  ) SELECT name,COUNT(*) AS bookings,COALESCE(SUM(nag),0) AS nag,
    SUM(CASE WHEN state='Delivered' THEN 1 ELSE 0 END) AS delivered
    FROM facts GROUP BY name ORDER BY bookings DESC,name LIMIT 10`).all(...values)
    .map(r=>({...r,pending:Math.max(0,r.bookings-r.delivered)}));

  const pMap=new Map();
  for(const r of [...livePayments,...wbPayments]){
    const key=String(r.label||'Unspecified').trim().toUpperCase();
    const prev=pMap.get(key)||{label:key,count:0,nag:0};
    prev.count+=Number(r.count||0);prev.nag+=Number(r.nag||0);
    pMap.set(key,prev);
  }
  const paymentSummary=[...pMap.values()].sort((a,b)=>b.count-a.count);

  const topDestinations=db.prepare(`WITH scoped AS (${scoped}), facts AS (
    SELECT destination,nag FROM scoped
    ${includeWorkbook ? `UNION ALL SELECT destination,nag FROM workbook_bookings WHERE ${wbWhere}` : ''}
  ) SELECT UPPER(COALESCE(NULLIF(TRIM(destination),''),'Unspecified')) AS label,
    COUNT(*) AS count,COALESCE(SUM(nag),0) AS nag FROM facts
    GROUP BY UPPER(COALESCE(NULLIF(TRIM(destination),''),'Unspecified'))
    ORDER BY count DESC,label LIMIT 8`).all(...values);

  const totalParties=Number((employee.role==='owner'?db.prepare('SELECT COUNT(*) AS n FROM parties').get():db.prepare('SELECT COUNT(*) AS n FROM parties WHERE branch_id=?').get(employee.branch_id))?.n||0);
  const branchParties=selectedBranch?Number(db.prepare('SELECT COUNT(*) AS n FROM parties WHERE branch_id=? AND active=1').get(selectedBranch.id)?.n||0):totalParties;
  const missingFromBookings=(!isLocScoped&&employee.role==='owner'&&wbTotals.total>0)?countMissingBookingParties(db):0;
  const partySummary={totalParties,branchParties,missingFromBookings};

  return {employee,branches,totals,trend,trendDate,trendFallback,recent,topConsignors,paymentSummary,topDestinations,partySummary,workbookPreset,date,locationScoped:isLocScoped};
}
