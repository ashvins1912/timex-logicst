// Aggregate-only release evidence. Never send names, addresses, contacts or booking IDs to logs.
export async function workbookAudit(client) {
  const tables=['workbook_sheets','workbook_rows','workbook_bookings','workbook_routes',
    'workbook_staff_attendance','workbook_vehicle_gps','migration_booking_ids','consignments',
    'parties','vehicles','employees','branches','delivery_vendors','vendor_locations','hr_attendance','delivery_records'];
  const counts=tables.map((t,i)=>'SELECT '+i+' AS idx,count(*) AS n FROM '+t);
  const {rows}=await client.query(counts.join(' UNION ALL ')+' ORDER BY idx');
  const {rows:[facts]}=await client.query(`SELECT
    count(*) FILTER (WHERE b.delivery_status='Delivered') AS delivered,
    count(*) FILTER (WHERE b.delivery_status='Pending') AS pending,
    count(*) FILTER (WHERE trim(b.booked_by_email)<>'') AS has_booker,
    count(*) FILTER (WHERE trim(b.source_station)<>'') AS has_station,
    count(*) FILTER (WHERE trim(b.destination)<>'') AS has_city,
    count(*) FILTER (WHERE trim(b.driver_name)<>'') AS has_driver,
    count(DISTINCT upper(trim(b.booked_by_email))) AS booker_keys,
    count(DISTINCT b.booking_date) AS days,
    (SELECT count(DISTINCT upper(trim(staff_name))) FROM workbook_staff_attendance) AS staff_keys,
    (SELECT count(*) FROM workbook_rows WHERE lower(sheet_name) LIKE '%vendor%') AS vendor_archive,
    (SELECT count(*) FROM workbook_rows WHERE lower(sheet_name) LIKE '%employee%') AS employee_archive
    FROM workbook_bookings b`);
  console.log('Workbook database totals',JSON.stringify(Object.fromEntries(tables.map((t,i)=>[t,Number(rows[i].n)]))));
  console.log('Workbook source coverage',JSON.stringify(facts));
}
