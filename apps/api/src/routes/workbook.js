import {mappingStatus,reconcilePending} from "../../../../packages/db/src/seed/reconcile.js";
import { getPresetStatus, presetWorkbookOnce } from "../../../../packages/db/src/seed/preset-once.js";
import { syncPartiesFromWorkbook, syncCreditRatesFromWorkbook, countMissingBookingParties } from "../../../../packages/db/src/seed/sync-parties.js";
import { syncAllWorkbookDomains } from "../../../../packages/db/src/seed/sync-workbook-all.js";

const OWNER_ONLY_SHEETS = new Set([
  "Billing Detail Settings",
  "Billing Rates",
  "Courier Minimum Charges",
  "Staff Basic Payment",
  "Staff Monthly Payment",
  "Staff Payroll Ledger",
  "Staff Payment Adjusted",
  "Payment Entry Combined",
  "Staff Cash Deposits",
  "Manager Cash Receipt Days",
  "Rajesh Deposit Totals",
  "Manager Pending Amount",
  "Owner Staff Accounts",
  "Owner Staff Account Cards",
  "Manager Payment Register",
]);

const fail = (status, message) => Object.assign(new Error(message), { status });

function intParam(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function redactBooking(row, isOwner) {
  const copy = { ...row };
  delete copy.raw_json;
  if (!isOwner && copy.payment_type === "CREDIT") {
    copy.amount_paise = null;
    copy.actual_received_paise = null;
    copy.invoice_value_paise = null;
    copy.redacted = true;
  }
  return copy;
}

export function workbookRoutes(db, employee, method, path, url, payload) {
  if (!path.startsWith("/api/workbook")) return undefined;

  const isOwner = employee.role === "owner";
  const branchName=isOwner?null:db.prepare("SELECT name FROM branches WHERE id=?").get(employee.branch_id)?.name;
  const bookingScope=isOwner?"1=1":branchName?"UPPER(TRIM(source_station))=UPPER(TRIM(?))":"1=0";
  const bookingArgs=!isOwner&&branchName?[branchName]:[];

  if (path === "/api/workbook/reconciliation") {
    if (!isOwner) throw fail(403,"Owner access required for reconciliation.");
    if (method === "GET") return mappingStatus(db);
    if (method === "POST") {
      if (payload?.confirm !== true) throw fail(400,"Confirm reconciliation.");
      return reconcilePending(db,employee,{activate:payload.activate===true,limit:100});
    }
  }


  // Preset status (safe summary for authenticated Owner/Admin/Staff)
  if (method === "GET" && path === "/api/workbook/status") {
    const status = getPresetStatus(db);
    if(!isOwner)return {preset:status.preset,appliedAt:status.appliedAt,counts:{bookings:Number(db.prepare("SELECT COUNT(*) n FROM workbook_bookings WHERE "+bookingScope).get(...bookingArgs).n),coreParties:Number(db.prepare("SELECT COUNT(*) n FROM parties WHERE branch_id=?").get(employee.branch_id).n),coreBranches:branchName?1:0}};
    const counts = {
      sheets: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_sheets").get()?.n || 0),
      archivedRows: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_rows").get()?.n || 0),
      bookings: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_bookings").get()?.n || 0),
      routes: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_routes").get()?.n || 0),
      vehicleGps: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_vehicle_gps").get()?.n || 0),
      attendance: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_staff_attendance").get()?.n || 0),
      billingRates: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_billing_rates").get()?.n || 0),
      cashDeposits: Number(db.prepare("SELECT COUNT(*) AS n FROM workbook_cash_deposits").get()?.n || 0),
      coreBranches: Number(db.prepare("SELECT COUNT(*) AS n FROM branches").get()?.n || 0),
      coreParties: Number(db.prepare("SELECT COUNT(*) AS n FROM parties").get()?.n || 0),
      coreVehicles: Number(db.prepare("SELECT COUNT(*) AS n FROM vehicles").get()?.n || 0),
      coreEmployees: Number(db.prepare("SELECT COUNT(*) AS n FROM employees").get()?.n || 0),
      coreAttendance: Number(db.prepare("SELECT COUNT(*) AS n FROM hr_attendance").get()?.n || 0),
      coreSalary: Number(db.prepare("SELECT COUNT(*) AS n FROM hr_salary").get()?.n || 0),
      corePayroll: Number(db.prepare("SELECT COUNT(*) AS n FROM hr_payroll").get()?.n || 0),
      coreDeposits: Number(db.prepare("SELECT COUNT(*) AS n FROM staff_deposits").get()?.n || 0),
      coreCreditRates: Number(db.prepare("SELECT COUNT(*) AS n FROM credit_rates").get()?.n || 0),
      coreWheelseyeVehicles: Number(db.prepare("SELECT COUNT(*) AS n FROM wheelseye_vehicles").get()?.n || 0),
      coreVendors: Number(db.prepare("SELECT COUNT(*) AS n FROM delivery_vendors").get()?.n || 0),
      missingBookingParties: countMissingBookingParties(db),
    };
    return { ...status, counts };
  }

  // Overview analytics across seeded workbook tables
  if (method === "GET" && path === "/api/workbook/overview") {
    const status = getPresetStatus(db);
    const totals = db
      .prepare(
        `SELECT
          COUNT(*) AS totalBookings,
          COALESCE(SUM(nag), 0) AS totalNag,
          COALESCE(SUM(weight_kg), 0) AS totalWeightKg,
          SUM(CASE WHEN delivery_status='Delivered' THEN 1 ELSE 0 END) AS deliveredCount,
          SUM(CASE WHEN delivery_status<>'Delivered' THEN 1 ELSE 0 END) AS pendingCount,
          MIN(NULLIF(booking_date,'')) AS minDate,
          MAX(NULLIF(booking_date,'')) AS maxDate
         FROM workbook_bookings WHERE ${bookingScope}`,
      )
      .get(...bookingArgs);

    const byPayment = db
      .prepare(
        `SELECT payment_type AS label, COUNT(*) AS count, COALESCE(SUM(nag),0) AS nag
         FROM workbook_bookings WHERE ${bookingScope} GROUP BY payment_type ORDER BY count DESC`,
      )
      .all(...bookingArgs);

    const byStatus = db
      .prepare(
        `SELECT COALESCE(NULLIF(delivery_status,''),'Unknown') AS label, COUNT(*) AS count
         FROM workbook_bookings WHERE ${bookingScope} GROUP BY label ORDER BY count DESC`,
      )
      .all(...bookingArgs);

    const topDestinations = db
      .prepare(
        `SELECT COALESCE(NULLIF(destination,''),'Unspecified') AS label, COUNT(*) AS count, COALESCE(SUM(nag),0) AS nag
         FROM workbook_bookings WHERE ${bookingScope} GROUP BY label ORDER BY count DESC LIMIT 12`,
      )
      .all(...bookingArgs);

    const dailyTrend = db
      .prepare(
        `SELECT booking_date AS day, COUNT(*) AS count, COALESCE(SUM(nag),0) AS nag
         FROM workbook_bookings WHERE ${bookingScope} AND booking_date<>'' GROUP BY booking_date ORDER BY booking_date DESC LIMIT 20`,
      )
      .all(...bookingArgs)
      .reverse();

    const bySourceStation = db
      .prepare(
        `SELECT COALESCE(NULLIF(source_station,''),'Unspecified') AS label, COUNT(*) AS count
         FROM workbook_bookings WHERE ${bookingScope} GROUP BY label ORDER BY count DESC`,
      )
      .all(...bookingArgs);

    const attendanceSummary = isOwner ? db
      .prepare(
        `SELECT COALESCE(NULLIF(status,''),'Unknown') AS label, COUNT(*) AS count
         FROM workbook_staff_attendance GROUP BY label ORDER BY count DESC`,
      )
      .all() : [];

    const finance = isOwner
      ? {
          bookedAmountPaise: Number(
            db
              .prepare(
                "SELECT COALESCE(SUM(amount_paise),0) AS s FROM workbook_bookings",
              )
              .get()?.s || 0,
          ),
          actualReceivedPaise: Number(
            db
              .prepare(
                "SELECT COALESCE(SUM(actual_received_paise),0) AS s FROM workbook_bookings",
              )
              .get()?.s || 0,
          ),
          totalDepositsPaise: Number(
            db
              .prepare(
                "SELECT COALESCE(SUM(pay_paise),0) AS s FROM workbook_cash_deposits",
              )
              .get()?.s || 0,
          ),
          cashDepositsPaise: Number(
            db
              .prepare(
                "SELECT COALESCE(SUM(pay_cash_paise),0) AS s FROM workbook_cash_deposits",
              )
              .get()?.s || 0,
          ),
          upiDepositsPaise: Number(
            db
              .prepare(
                "SELECT COALESCE(SUM(pay_upi_paise),0) AS s FROM workbook_cash_deposits",
              )
              .get()?.s || 0,
          ),
        }
      : null;

    const topConsignors = db
      .prepare(
        `SELECT UPPER(TRIM(from_party)) AS label, COUNT(*) AS count, COALESCE(SUM(nag),0) AS nag,
                SUM(CASE WHEN delivery_status='Delivered' THEN 1 ELSE 0 END) AS delivered
         FROM workbook_bookings WHERE ${bookingScope} AND TRIM(from_party)<>'' GROUP BY UPPER(TRIM(from_party)) ORDER BY count DESC, label LIMIT 12`,
      )
      .all(...bookingArgs)
      .map((r) => ({
        label: r.label,
        count: Number(r.count || 0),
        nag: Number(r.nag || 0),
        delivered: Number(r.delivered || 0),
      }));

    const topConsignees = db
      .prepare(
        `SELECT UPPER(TRIM(to_party)) AS label, COUNT(*) AS count, COALESCE(SUM(nag),0) AS nag
         FROM workbook_bookings WHERE ${bookingScope} AND TRIM(to_party)<>'' GROUP BY UPPER(TRIM(to_party)) ORDER BY count DESC, label LIMIT 12`,
      )
      .all(...bookingArgs)
      .map((r) => ({
        label: r.label,
        count: Number(r.count || 0),
        nag: Number(r.nag || 0),
      }));

    return {
      preset: status.preset,
      sourceFile: status.sourceFile || null,
      appliedAt: status.appliedAt || null,
      totals: {
        totalBookings: Number(totals?.totalBookings || 0),
        totalNag: Number(totals?.totalNag || 0),
        totalWeightKg: Math.round(Number(totals?.totalWeightKg || 0) * 100) / 100,
        deliveredCount: Number(totals?.deliveredCount || 0),
        pendingCount: Number(totals?.pendingCount || 0),
        minDate: totals?.minDate || "",
        maxDate: totals?.maxDate || "",
      },
      byPayment,
      byStatus,
      topDestinations,
      topConsignors,
      topConsignees,
      dailyTrend,
      bySourceStation,
      attendanceSummary,
      finance,
    };
  }

  // Filterable, paginated To-Pay Bookings explorer
  if (method === "GET" && path === "/api/workbook/bookings") {
    const page = intParam(url.searchParams.get("page"), 1, 1, 5000);
    const limit = intParam(url.searchParams.get("limit"), 50, 1, 200);
    const offset = (page - 1) * limit;

    const where = [bookingScope];
    const params = [...bookingArgs];

    const q = (url.searchParams.get("q") || "").trim();
    if (q) {
      where.push(
        "(UPPER(bilty_no) LIKE UPPER(?) OR UPPER(booking_id) LIKE UPPER(?) OR UPPER(from_party) LIKE UPPER(?) OR UPPER(to_party) LIKE UPPER(?) OR UPPER(destination) LIKE UPPER(?))",
      );
      const like = `%${q}%`;
      params.push(like, like, like, like, like);
    }
    const paymentType = (url.searchParams.get("paymentType") || "").trim();
    if (paymentType) {
      where.push("payment_type=?");
      params.push(paymentType);
    }
    const deliveryStatus = (url.searchParams.get("deliveryStatus") || "").trim();
    if (deliveryStatus) {
      where.push("delivery_status=?");
      params.push(deliveryStatus);
    }
    const destination = (url.searchParams.get("destination") || "").trim();
    if (destination) {
      where.push("UPPER(destination)=UPPER(?)");
      params.push(destination);
    }
    const sourceStation = (url.searchParams.get("sourceStation") || "").trim();
    if (sourceStation) {
      where.push("UPPER(source_station)=UPPER(?)");
      params.push(sourceStation);
    }
    const dateFrom = (url.searchParams.get("dateFrom") || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
      where.push("booking_date>=?");
      params.push(dateFrom);
    }
    const dateTo = (url.searchParams.get("dateTo") || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
      where.push("booking_date<=?");
      params.push(dateTo);
    }

    const sqlWhere = where.length ? " WHERE " + where.join(" AND ") : "";
    const total = Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM workbook_bookings" + sqlWhere)
        .get(...params)?.n || 0,
    );
    const rows = db
      .prepare(
        `SELECT * FROM workbook_bookings${sqlWhere} ORDER BY booking_date DESC, bilty_no DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset)
      .map((r) => redactBooking(r, isOwner));

    return { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)), rows };
  }

  // Routes + Vehicle GPS snapshots
  if (method === "GET" && path === "/api/workbook/routes") {
    if(!isOwner)throw fail(403,"Owner access required for workbook GPS and route snapshots.");
    const routes = db
      .prepare("SELECT * FROM workbook_routes ORDER BY route, destination")
      .all();
    const gps = db
      .prepare("SELECT * FROM workbook_vehicle_gps ORDER BY id")
      .all();
    return { routes, gps };
  }

  // Staff attendance records
  if (method === "GET" && path === "/api/workbook/attendance") {
    if(!isOwner)throw fail(403,"Owner access required for workbook attendance archive.");
    const page = intParam(url.searchParams.get("page"), 1, 1, 5000);
    const limit = intParam(url.searchParams.get("limit"), 50, 1, 200);
    const offset = (page - 1) * limit;
    const where = [];
    const params = [];
    const q = (url.searchParams.get("q") || "").trim();
    if (q) {
      where.push("(UPPER(staff_name) LIKE UPPER(?) OR UPPER(route) LIKE UPPER(?))");
      params.push(`%${q}%`, `%${q}%`);
    }
    const status = (url.searchParams.get("status") || "").trim();
    if (status) {
      where.push("status=?");
      params.push(status);
    }
    const day = (url.searchParams.get("day") || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      where.push("day=?");
      params.push(day);
    }
    const sqlWhere = where.length ? " WHERE " + where.join(" AND ") : "";
    const total = Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM workbook_staff_attendance" + sqlWhere)
        .get(...params)?.n || 0,
    );
    const rows = db
      .prepare(
        `SELECT * FROM workbook_staff_attendance${sqlWhere} ORDER BY day DESC, staff_name LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset);
    return { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)), rows };
  }

  // Billing rates (Owner-only)
  if (method === "GET" && path === "/api/workbook/rates") {
    if (!isOwner) throw fail(403, "Owner access required for workbook billing rates.");
    const rows = db
      .prepare(
        "SELECT * FROM workbook_billing_rates ORDER BY source_sheet, party_type, party_name, location",
      )
      .all();
    return { total: rows.length, rows };
  }

  // Staff cash deposits (Owner-only)
  if (method === "GET" && path === "/api/workbook/deposits") {
    if (!isOwner) throw fail(403, "Owner access required for workbook cash deposits.");
    const rows = db
      .prepare(
        "SELECT * FROM workbook_cash_deposits ORDER BY hisaab_date DESC, saved_at DESC",
      )
      .all();
    return { total: rows.length, rows };
  }

  // List all 69 sheets
  if (method === "GET" && path === "/api/workbook/sheets") {
    if (!isOwner) throw fail(403,"Owner access required for the raw workbook archive.");
    const sheets = db
      .prepare("SELECT * FROM workbook_sheets ORDER BY sheet_index")
      .all()
      .map((s) => ({
        name: s.name,
        index: Number(s.sheet_index),
        state: s.state,
        isRender: Boolean(s.is_render),
        rowCount: Number(s.row_count),
        headers: JSON.parse(s.headers_json || "[]"),
        ownerOnly: OWNER_ONLY_SHEETS.has(s.name),
      }))
      .filter((s) => isOwner || !s.ownerOnly);
    return { total: sheets.length, sheets };
  }

  // Read paginated raw rows for any sheet
  const sheetMatch = /^\/api\/workbook\/sheets\/([^/]+)$/.exec(path);
  if (method === "GET" && sheetMatch) {
    const sheetName = decodeURIComponent(sheetMatch[1]);
    if (!isOwner) {
      throw fail(403, "Owner access required for this workbook sheet.");
    }
    const meta = db
      .prepare("SELECT * FROM workbook_sheets WHERE name=?")
      .get(sheetName);
    if (!meta) throw fail(404, "Workbook sheet not found.");
    const page = intParam(url.searchParams.get("page"), 1, 1, 5000);
    const limit = intParam(url.searchParams.get("limit"), 50, 1, 200);
    const offset = (page - 1) * limit;
    const total = Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM workbook_rows WHERE sheet_name=?")
        .get(sheetName)?.n || 0,
    );
    const rows = db
      .prepare(
        "SELECT row_index, data_json FROM workbook_rows WHERE sheet_name=? ORDER BY row_index LIMIT ? OFFSET ?",
      )
      .all(sheetName, limit, offset)
      .map((r) => ({ rowIndex: Number(r.row_index), ...JSON.parse(r.data_json) }));
    return {
      sheet: {
        name: meta.name,
        index: Number(meta.sheet_index),
        state: meta.state,
        isRender: Boolean(meta.is_render),
        rowCount: Number(meta.row_count),
        headers: JSON.parse(meta.headers_json || "[]"),
      },
      page,
      limit,
      total,
      pages: Math.max(1, Math.ceil(total / limit)),
      rows,
    };
  }

  // Owner: idempotently sync missing consignors/consignees, enrich party metadata, and sync CREDIT rates
  if (method === "POST" && path === "/api/workbook/sync-parties") {
    if (!isOwner) {
      throw fail(403, "Only Owner can sync company-wide parties from workbook data.");
    }
    const result = syncPartiesFromWorkbook(db);
    const rateResult = syncCreditRatesFromWorkbook(db, employee.id);
    try {
      db.prepare(
        "INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,?,?,?)",
      ).run(
        employee.id,
        "workbook_parties_synced",
        "parties",
        `+${result.inserted}/~${result.enriched + result.cityUpdated + result.reassigned}/rates+${rateResult.inserted}`,
        new Date().toISOString(),
      );
    } catch {
      // Audit optional on minimal schemas.
    }
    return { ok: true, ...result, creditRatesInserted: rateResult.inserted, totalCreditRates: rateResult.totalCreditRates };
  }

  // Owner: idempotently sync ALL workbook domains (staff, attendance, salary, payroll, deposits, parties, credit rates, vehicles, vendors)
  if (method === "POST" && path === "/api/workbook/sync-all") {
    if (!isOwner) {
      throw fail(403, "Only Owner can sync all workbook data into the live database.");
    }
    const summary = syncAllWorkbookDomains(db, employee.id);
    try {
      db.prepare(
        "INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,?,?,?)",
      ).run(
        employee.id,
        "workbook_all_synced",
        "workbook",
        `emp+${summary.employees.inserted}/att+${summary.attendance.inserted}/pay+${summary.payroll.payrollInserted}/dep+${summary.deposits.inserted}/rates+${summary.creditRates.inserted}/veh+${summary.vehicles.gpsInserted}`,
        new Date().toISOString(),
      );
    } catch {
      // Audit optional on minimal schemas.
    }
    return summary;
  }

  // Owner-only one-time preset via JSON payload
  if (method === "POST" && path === "/api/workbook/preset") {
    if (!isOwner) throw fail(403, "Only the Owner can apply a workbook preset.");
    if (!payload || !payload.bundle) {
      throw fail(400, "Provide a workbook extract bundle.");
    }
    const result = presetWorkbookOnce(db, payload.bundle, {
      presetKey: payload.presetKey || undefined,
      appliedBy: employee.id,
    });
    if (!result.skipped) {
      result.sync = syncAllWorkbookDomains(db, employee.id);
    }
    return result;
  }

  return undefined;
}
