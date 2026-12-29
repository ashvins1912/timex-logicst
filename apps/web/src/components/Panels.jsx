import React, { memo, useLayoutEffect, useRef } from "react";
import { install } from "timex:controllers";
function OperationsPage() {
  return (
    <>
      <section id="operations-page" hidden>
        <div className="heading">
          <div>
            <h1 id="ops-title"></h1>
            <p id="ops-subtitle" className="muted"></p>
          </div>
          <button id="ops-add" className="primary" type="button">
            + Add
          </button>
        </div>
        <p id="ops-message" className="master-message" role="status" hidden></p>
        <section id="ops-editor" className="panel master-editor" hidden>
          <div className="panel-head">
            <h2 id="ops-editor-title"></h2>
            <button id="ops-cancel" className="secondary" type="button">
              Cancel
            </button>
          </div>
          <form id="ops-form">
            <div id="ops-fields" className="form-grid"></div>
            <div id="ops-total" className="notice" hidden></div>
            <p id="ops-error" role="alert" className="error"></p>
            <div className="form-actions">
              <button id="ops-save" className="primary" type="submit">
                Save
              </button>
            </div>
          </form>
        </section>
        <section id="courier-lane-panel" className="panel recent" hidden>
          <details>
            <summary>Courier serial lane setup (Owner)</summary>
            <p className="muted">
              Assign each employee their verified 2-digit serial lane once. Do
              not start production until existing data and last issued serials
              are reconciled.
            </p>
            <form id="courier-lane-form" className="form-grid">
              <label>
                Employee<select name="employeeId" required></select>
              </label>
              <label>
                Lane (01–99)
                <input
                  name="lane"
                  type="number"
                  min="1"
                  max="99"
                  step="1"
                  required
                />
              </label>
              <button type="submit" className="secondary">
                Assign lane
              </button>
            </form>
            <p id="courier-lane-message" role="status" className="muted"></p>
          </details>
        </section>
        <section id="ops-queue" className="panel recent" hidden>
          <div className="panel-head">
            <div>
              <h2>Legacy booking recovery</h2>
              <p className="muted">
                Only older drafts appear here; new bookings require database confirmation.
              </p>
            </div>
            <button id="ops-sync" className="secondary" type="button">
              Recover legacy drafts
            </button>
          </div>
          <button id="ops-retry-pending" className="secondary" type="button" hidden>Retry unconfirmed booking</button>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Temporary ID</th>
                  <th>Destination</th>
                  <th>NAG</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="queue-body"></tbody>
            </table>
          </div>
          <p id="queue-empty" className="empty">
            No legacy drafts on this device.
          </p>
        </section>
        <section className="panel">
          <form id="booking-filters" className="booking-filters" hidden>
            <label>
              Bilty No{" "}
              <input
                name="bilty"
                inputMode="text"
                pattern="[A-Za-z0-9][A-Za-z0-9.]{0,31}"
                maxLength="32"
                placeholder="Exact bilty number"
              />
            </label>
            <label>
              Booking Date <input name="date" type="date" />
            </label>
            <label>
              Payment Type{" "}
              <select name="payment">
                <option value="">All</option>
                <option>TO-PAY</option>
                <option>PAID</option>
                <option>CREDIT</option>
                <option>COURIER</option>
              </select>
            </label>
            <label>
              Delivery Status{" "}
              <select name="status">
                <option value="">All</option>
                <option>Pending</option>
                <option>Delivered</option>
                <option>Booked</option>
                <option>In transit</option>
              </select>
            </label>
            <div className="booking-filter-actions">
              <button type="submit" className="primary">
                Search
              </button>
              <button id="booking-clear" type="button" className="secondary">
                Clear
              </button>
            </div>
          </form>
          <p
            id="booking-summary"
            className="muted"
            aria-live="polite"
            hidden
          ></p>
          <div className="master-toolbar">
            <label className="search-label">
              Search <input id="ops-search" placeholder="Search records" />
            </label>
            <button id="ops-refresh" className="secondary" type="button">
              Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead id="ops-head"></thead>
              <tbody id="ops-body"></tbody>
            </table>
          </div>
          <p id="ops-empty" className="empty" hidden></p>
          <p className="muted" id="ops-count"></p>
          <nav
            id="booking-pages"
            className="booking-filter-actions"
            aria-label="Booking list pages"
            hidden
          >
            <button type="button" className="secondary" id="booking-prev">
              Previous
            </button>
            <span id="booking-page-label" aria-live="polite"></span>
            <button type="button" className="secondary" id="booking-next">
              Next
            </button>
          </nav>
        </section>
      </section>
    </>
  );
}
function ManifestPage() {
  return (
    <>
      <section id="manifest-page" hidden>
        <div className="heading">
          <div>
            <h1>Vehicle manifests</h1>
            <p className="muted">
              Load, outscan, dispatch and receive at the destination branch.
            </p>
          </div>
          <button id="manifest-new" className="primary" type="button">
            + New manifest
          </button>
        </div>
        <p
          id="manifest-message"
          className="master-message"
          role="status"
          hidden
        ></p>
        <section className="panel recent" id="shipment-scan-panel">
          <h2>Shipment Inscan / Outscan</h2>
          <p className="muted">
            Scan a final bilty barcode with a USB/Bluetooth keyboard scanner or
            enter the number. No need to search for its manifest.
          </p>
          <form id="shipment-scan" className="scan-form">
            <label>
              Scan action
              <select name="action">
                <option value="outscan">Shipment Outscan</option>
                <option value="inscan">Shipment Inscan</option>
              </select>
            </label>
            <label>
              Barcode / Bilty number
              <input
                name="biltyNo"
                type="text"
                inputMode="text"
                pattern="[A-Za-z0-9][A-Za-z0-9.]{0,31}"
                maxLength="32"
                required
                autoComplete="off"
                placeholder="Scan barcode"
              />
            </label>
            <label id="shipment-nag-label" hidden>
              Received NAG
              <input name="nagReceived" type="number" min="0" step="1" />
            </label>
            <label id="shipment-damage-label" hidden>
              Damaged NAG
              <input
                name="damageNag"
                type="number"
                min="0"
                step="1"
                defaultValue="0"
              />
            </label>
            <label id="shipment-exception-label" hidden>
              Shortage / damage reason
              <input
                name="exceptionNote"
                maxLength="500"
                placeholder="Required for discrepancy"
              />
            </label>
            <button className="primary" type="submit">
              Record scan
            </button>
          </form>
          <p
            id="shipment-scan-result"
            className="notice"
            role="status"
            hidden
          ></p>
        </section>

        <section className="panel master-editor" id="manifest-editor" hidden>
          <div className="panel-head">
            <h2>New vehicle manifest</h2>
            <button className="secondary" id="manifest-close" type="button">
              Cancel
            </button>
          </div>
          <form id="manifest-form">
            <div className="form-grid">
              <label>
                Origin branch<select name="originBranchId" required></select>
              </label>
              <label>
                Destination branch
                <select name="destinationBranchId" required></select>
              </label>
              <label>
                Vehicle<select name="vehicleId" required></select>
              </label>
              <label>
                Driver name
                <input name="driverName" required maxLength="100" />
              </label>
              <label>
                Driver phone
                <input name="driverPhone" maxLength="40" />
              </label>
              <label>
                Remarks
                <input name="remarks" maxLength="250" />
              </label>
            </div>
            <h2 className="manifest-subheading">
              Select eligible consignments
            </h2>
            <p className="muted">
              Only positive-weight bilties without pending edits or existing
              manifests are listed (latest 1,000).
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Select</th>
                    <th>Bilty</th>
                    <th>Consignor</th>
                    <th>Consignee</th>
                    <th>City / goods</th>
                    <th>NAG</th>
                    <th>Weight kg</th>
                  </tr>
                </thead>
                <tbody id="manifest-pick"></tbody>
              </table>
            </div>
            <p id="manifest-pick-empty" className="empty" hidden>
              No eligible consignments.
            </p>
            <p id="manifest-totals" className="notice">
              0 selected
            </p>
            <p id="manifest-error" className="error" role="alert"></p>
            <div className="form-actions">
              <button className="primary" type="submit" id="manifest-save">
                Create manifest
              </button>
            </div>
          </form>
        </section>
        <section id="manifest-detail" className="panel recent" hidden>
          <div className="panel-head">
            <div>
              <h2 id="manifest-detail-title"></h2>
              <p id="manifest-detail-route" className="muted"></p>
            </div>
            <div className="record-actions">
              <a
                className="secondary pdf-link"
                id="manifest-print"
                target="_blank"
                rel="noopener"
              >
                Manifest PDF
              </a>
              <button
                id="manifest-detail-close"
                className="secondary"
                type="button"
              >
                Close
              </button>
            </div>
          </div>
          <p className="notice" id="manifest-detail-status"></p>
          <form id="manifest-scan" className="scan-form">
            <label>
              Scan action<select name="action" required></select>
            </label>
            <label>
              Bilty number
              <input
                name="biltyNo"
                type="text"
                inputMode="text"
                pattern="[A-Za-z0-9][A-Za-z0-9.]{0,31}"
                maxLength="32"
                required
                placeholder="Scan barcode or enter no."
              />
            </label>
            <label id="manifest-nag-label" hidden>
              Received NAG
              <input name="nagReceived" type="number" min="0" step="1" />
            </label>
            <label id="manifest-damage-label" hidden>
              Damaged NAG
              <input
                name="damageNag"
                type="number"
                min="0"
                step="1"
                defaultValue="0"
              />
            </label>
            <label id="manifest-exception-label" hidden>
              Shortage / damage reason
              <input
                name="exceptionNote"
                maxLength="500"
                placeholder="Required for discrepancy"
              />
            </label>
            <button className="primary" type="submit">
              Record scan
            </button>
          </form>
          <div className="record-actions manifest-actions">
            <button
              id="manifest-dispatch"
              className="primary"
              type="button"
              hidden
            >
              Dispatch vehicle
            </button>
            <button
              id="manifest-cancel"
              className="secondary"
              type="button"
              hidden
            >
              Cancel draft
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Bilty</th>
                  <th>Consignor / Consignee</th>
                  <th>Delivery city</th>
                  <th>NAG</th>
                  <th>Weight kg</th>
                  <th>Loaded</th>
                  <th>Outscan</th>
                  <th>Inscan</th>
                  <th>Received / damaged NAG</th>
                  <th>Print</th>
                </tr>
              </thead>
              <tbody id="manifest-items"></tbody>
            </table>
          </div>
          <details>
            <summary>Scan history</summary>
            <div id="manifest-events"></div>
          </details>
        </section>
        <section className="panel">
          <div className="master-toolbar">
            <label className="search-label">
              Search{" "}
              <input
                id="manifest-search"
                placeholder="Manifest, date, vehicle or branch"
              />
            </label>
            <button id="manifest-refresh" className="secondary" type="button">
              Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Manifest</th>
                  <th>Date</th>
                  <th>Origin → Destination</th>
                  <th>Vehicle</th>
                  <th>Bilties / NAG</th>
                  <th>Weight kg</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="manifest-list"></tbody>
            </table>
          </div>
          <p id="manifest-empty" className="empty" hidden>
            No manifests.
          </p>
        </section>
      </section>
    </>
  );
}
function TrackingPage() {
  return (
    <>
      <section id="tracking-page" hidden>
        <div className="heading">
          <div>
            <h1>Tracking & delivery</h1>
            <p className="muted">
              Find shipments, pending deliveries and receipt exceptions.
            </p>
          </div>
        </div>
        <section className="panel">
          <form id="tracking-search" className="scan-form">
            <label>
              Bilty number / barcode
              <input
                name="biltyNo"
                type="text"
                inputMode="text"
                pattern="[A-Za-z0-9][A-Za-z0-9.]{0,31}"
                maxLength="32"
                required
                placeholder="Enter or scan bilty"
              />
            </label>
            <button className="primary" type="submit">
              Track shipment
            </button>
          </form>
          <p id="tracking-message" role="status" className="notice" hidden></p>
        </section>
        <section id="tracking-detail" className="panel recent" hidden>
          <div className="panel-head">
            <h2 id="tracking-title"></h2>
            <button type="button" className="secondary" id="tracking-close">
              Close
            </button>
          </div>
          <div id="tracking-summary" className="form-grid"></div>
          <div id="tracking-exception" className="notice" hidden></div>
          <form id="tracking-resolve" className="master-editor" hidden>
            <h2>Resolve receipt discrepancy</h2>
            <p className="muted">
              Record actual final counts and the reason for settlement or
              recovery. A zero receipt closes the exception without delivery.
            </p>
            <div className="form-grid">
              <label>
                Confirmed received NAG
                <input
                  name="receivedNag"
                  type="number"
                  min="0"
                  step="1"
                  required
                />
              </label>
              <label>
                Confirmed damaged NAG
                <input
                  name="damageNag"
                  type="number"
                  min="0"
                  step="1"
                  required
                />
              </label>
              <label>
                Resolution / authorization note
                <input name="note" maxLength="500" required />
              </label>
            </div>
            <button className="primary" type="submit">
              Resolve exception
            </button>
          </form>
          <form id="tracking-deliver" className="master-editor" hidden>
            <h2>Record delivery & POD</h2>
            <div className="form-grid">
              <label>
                Receiver name
                <input name="receiver" required maxLength="120" />
              </label>
              <label>
                Delivered NAG
                <input
                  type="number"
                  name="deliveredNag"
                  min="1"
                  step="1"
                  required
                />
              </label>
              <label>
                POD file (PDF/JPEG/PNG, max 3 MB after image compression). Images are saved as compressed JPEGs.
                <input
                  type="file"
                  name="pod"
                  accept="application/pdf,image/png,image/jpeg"
                  required
                />
              </label>
              <label>
                Delivery remarks
                <input name="note" maxLength="500" />
              </label>
              <div id="delivery-collection-fields" hidden>
                <label>
                  Booking amount (₹)
                  <input name="bookingAmount" readonly />
                </label>
                <label>
                  Actual received amount (₹)
                  <input
                    name="actualReceived"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    disabled
                  />
                </label>
                <label>
                  Amount received mode
                  <select name="paymentStatus" disabled>
                    <option value="">Select mode</option>
                    <option>CASH</option>
                    <option>UPI</option>
                    <option>N/A</option>
                    <option>SHOP CREDIT</option>
                    <option>NEELESH HOLD</option>
                    <option>STAFF HOLD</option>
                    <option>SHOP HOLD</option>
                  </select>
                </label>
                <p className="muted">
                  Only actual CASH / UPI counts in staff collection. HOLD / N/A
                  / SHOP CREDIT are tracked separately.
                </p>
              </div>
            </div>
            <p className="muted">
              For settled shortages/damage, confirm actual delivered count and
              obtain receiver acknowledgement in the POD.
            </p>
            <button className="primary" type="submit">
              Confirm delivery
            </button>
          </form>
          <p id="tracking-delivery-record"></p>
          <a id="tracking-pod" className="secondary pdf-link" hidden>
            Download POD
          </a>
          <h2 className="manifest-subheading">Movement history</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time (IST)</th>
                  <th>Event</th>
                  <th>Branch</th>
                  <th>Employee ID</th>
                  <th>Manifest</th>
                </tr>
              </thead>
              <tbody id="tracking-events"></tbody>
            </table>
          </div>
        </section>
        <section className="panel recent">
          <div className="master-toolbar">
            <label>
              Shipment report
              <select id="tracking-mode">
                <option value="pending">Pending delivery</option>
                <option value="exceptions">Shortage / damage</option>
                <option value="delivered">Delivered</option>
                <option value="all">All shipments</option>
              </select>
            </label>
            <button id="tracking-refresh" type="button" className="secondary">
              Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Bilty</th>
                  <th>Booking branch</th>
                  <th>Destination</th>
                  <th>Booked NAG</th>
                  <th>Received / damaged</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="tracking-list"></tbody>
            </table>
          </div>
          <p id="tracking-empty" className="empty" hidden>
            No shipments in this report.
          </p>
          <button id="tracking-more" className="secondary" type="button" hidden>
            Next 100
          </button>
        </section>
      </section>
    </>
  );
}
function AccountingPage() {
  return (
    <>
      <section id="accounting-page" hidden>
        <div className="heading">
          <div>
            <h1 id="accounting-title">Accounts</h1>
            <p className="muted">
              Branch-wise double-entry ledger, vouchers and freight invoices.
            </p>
          </div>
        </div>
        <section className="panel">
          <div className="master-toolbar">
            <label>
              Branch<select id="acct-branch"></select>
            </label>
            <label>
              Module
              <select id="acct-view">
                <option value="report">Reports & ledgers</option>
                <option value="voucher">New voucher</option>
                <option value="ledger">New ledger</option>
                <option value="invoice">Freight GST billing</option>
                <option value="courier-rate">
                  Courier Rate Master (Owner)
                </option>
                <option value="profile">GST profile (Owner)</option>
                <option value="controls">Period close &amp; bank reconciliation</option>
              </select>
            </label>
          </div>
          <p id="acct-message" className="notice" role="status" hidden></p>
        </section>
        <section className="panel recent" id="acct-report">
          <h2>Account reports</h2>
          <form id="acct-report-form" className="scan-form">
            <label>
              Report
              <select name="type">
                <option value="trial">Trial balance</option>
                <option value="pnl">Profit & loss</option>
                <option value="branch-pnl">
                  All branch comparison (Owner)
                </option>
                <option value="balance">Balance sheet</option>
                <option value="ledger">Ledger / party ledger</option>
                <option value="cash">Cash book</option>
                <option value="bank">Bank book</option>
                <option value="outstanding">Invoice outstanding</option>
                <option value="gst">GST register</option>
                <option value="vouchers">Voucher register</option>
              </select>
            </label>
            <label>
              From
              <input name="from" type="date" required />
            </label>
            <label>
              To / as of
              <input name="to" type="date" required />
            </label>
            <label id="acct-report-ledger">
              Ledger<select name="ledger"></select>
            </label>
            <button className="primary" type="submit">
              View report
            </button>
          </form>
          <p id="acct-report-summary" className="notice" hidden></p>
          <div className="table-wrap">
            <table>
              <thead id="acct-head"></thead>
              <tbody id="acct-rows"></tbody>
            </table>
          </div>
          <p id="acct-empty" className="empty" hidden>
            No records.
          </p>
        </section>
        <section className="panel recent" id="acct-voucher" hidden>
          <h2>Post voucher</h2>
          <p className="muted">
            Debits and credits must balance. Cash receipt is separate from
            billing.
          </p>
          <form id="acct-voucher-form">
            <div className="form-grid">
              <label>
                Voucher type
                <select name="kind">
                  <option value="receipt">Receipt</option>
                  <option value="payment">Payment</option>
                  <option value="contra">Contra</option>
                  <option value="journal">Journal</option>
                </select>
              </label>
              <label>
                Date
                <input name="date" type="date" required />
              </label>
              <label>
                Narration
                <input name="narration" required maxLength="500" />
              </label>
              <label>
                Allocate receipt to invoice (optional)
                <input
                  name="invoiceId"
                  type="number"
                  min="1"
                  placeholder="Invoice ID from outstanding report"
                />
              </label>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Ledger</th>
                    <th>Debit (INR)</th>
                    <th>Credit (INR)</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody id="acct-lines"></tbody>
              </table>
            </div>
            <div className="record-actions">
              <button type="button" id="acct-add-line" className="secondary">
                Add line
              </button>
              <button type="submit" className="primary">
                Post voucher
              </button>
            </div>
            <p id="acct-voucher-total" className="notice"></p>
          </form>
        </section>
        <section className="panel recent" id="acct-ledger" hidden>
          <h2>Create ledger</h2>
          <form id="acct-ledger-form">
            <div className="form-grid">
              <label>
                Ledger code
                <input name="code" required maxLength="20" />
              </label>
              <label>
                Ledger name
                <input name="name" required maxLength="100" />
              </label>
              <label>
                Account group
                <select name="type">
                  <option value="asset">Asset</option>
                  <option value="liability">Liability</option>
                  <option value="equity">Equity</option>
                  <option value="income">Income</option>
                  <option value="expense">Expense</option>
                </select>
              </label>
              <label>
                Book type
                <select name="subtype">
                  <option value="general">General</option>
                  <option value="cash">Cash</option>
                  <option value="bank">Bank</option>
                </select>
              </label>
            </div>
            <button className="primary" type="submit">
              Create ledger
            </button>
          </form>
        </section>
        <section className="panel recent" id="acct-profile" hidden>
          <h2>GST profile</h2>
          <p className="muted">
            Owner must confirm legal supplier details and tax treatment with
            accountant. No rate is assumed.
          </p>
          <form id="acct-profile-form">
            <div className="form-grid">
              <label>
                Registered legal name
                <input name="supplier" required maxLength="120" />
              </label>
              <label>
                Registered address
                <input name="address" required maxLength="250" />
              </label>
              <label>
                GSTIN
                <input name="gstin" required maxLength="15" />
              </label>
              <label>
                Supplier state code
                <input
                  name="stateCode"
                  required
                  pattern="[0-9]{2}"
                  maxLength="2"
                />
              </label>
              <label>
                Service accounting code (SAC)
                <input name="serviceCode" required maxLength="8" />
              </label>
              <label>
                Tax treatment
                <select name="taxMode">
                  <option value="FCM">Forward charge</option>
                  <option value="RCM">Reverse charge</option>
                  <option value="EXEMPT">Exempt</option>
                </select>
              </label>
              <label>
                GST rate (%)
                <input
                  name="rate"
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  required
                />
              </label>
              <label>
                Local tax
                <select name="localTax">
                  <option value="SGST">CGST + SGST</option>
                  <option value="UTGST">CGST + UTGST</option>
                </select>
              </label>
              <label>
                Bank name
                <input name="bankName" maxLength="100" />
              </label>
              <label>
                Account holder
                <input name="bankAccountName" maxLength="120" />
              </label>
              <label>
                Bank account number
                <input
                  name="bankAccountNo"
                  inputMode="numeric"
                  maxLength="34"
                />
              </label>
              <label>
                IFSC code
                <input name="bankIfsc" maxLength="11" />
              </label>
              <label>
                Bill total
                <select name="roundInvoice">
                  <option value="0">Exact paise</option>
                  <option value="1">Round to nearest rupee</option>
                </select>
              </label>
            </div>
            <label>
              <input type="checkbox" name="confirm" required /> I verified the
              tax configuration, optional bank details and invoice rounding
              policy.
            </label>
            <button className="primary" type="submit">
              Save GST profile
            </button>
          </form>
        </section>
        <section className="panel recent" id="acct-courier-rate" hidden>
          <h2>Courier Rate Master</h2>
          <p className="muted">
            Enter approved party and location-wise ₹/kg. Minimum applies
            separately to each bilty; enter 0 for no minimum. For RTO use source
            station.
          </p>
          <form id="acct-courier-rate-form">
            <div className="form-grid">
              <label>
                Billing party<select name="partyId" required></select>
              </label>
              <label>
                Billing location
                <input name="location" required maxLength="120" />
              </label>
              <label>
                ₹ per kg
                <input
                  type="number"
                  name="rate"
                  min="0.01"
                  step="0.01"
                  required
                />
              </label>
              <label>
                Minimum ₹
                <input
                  type="number"
                  name="minimum"
                  min="0"
                  step="0.01"
                  required
                />
              </label>
              <label>
                <input type="checkbox" name="active" defaultChecked /> Active
              </label>
            </div>
            <button type="submit" className="primary">
              Save approved rate
            </button>
          </form>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Party</th>
                  <th>Location</th>
                  <th>Rate/kg</th>
                  <th>Minimum</th>
                  <th>Status</th>
                  <th>Edit</th>
                </tr>
              </thead>
              <tbody id="acct-courier-rates"></tbody>
            </table>
          </div>
        </section>
        <section className="panel recent" id="acct-controls" hidden>
          <h2>Accounting controls</h2>
          <p id="acct-period-status" className="notice" role="status"></p>
          <form id="acct-period-form" className="form-grid">
            <label>Close through<input type="date" name="closedThrough" required /></label>
            <label>Reason<input name="reason" maxLength="250" required /></label>
            <label><input type="checkbox" name="confirm" required /> Permanently prevent new postings through this date</label>
            <button type="submit" className="primary">Close accounting period</button>
          </form>
          <h2>Manual bank reconciliation</h2>
          <form id="acct-bank-filter" className="form-grid">
            <label>From<input type="date" name="from" required /></label><label>To<input type="date" name="to" required /></label>
            <button type="submit" className="secondary">Load bank entries</button>
          </form>
          <div className="table-wrap"><table><thead><tr><th>Date</th><th>Voucher / entry</th><th>Bank ledger</th><th>Inflow</th><th>Outflow</th><th>Match</th></tr></thead><tbody id="acct-bank-rows"></tbody></table></div>
          <form id="acct-bank-match" className="form-grid">
            <label>Entry ID<input name="entryId" type="number" min="1" required /></label>
            <label>Statement date<input name="statementDate" type="date" required /></label>
            <label>Statement reference<input name="statementRef" maxLength="120" required /></label>
            <label>Amount (INR)<input name="amount" type="number" min="0.01" step="0.01" required /></label>
            <label>Direction<select name="direction"><option value="inflow">Inflow</option><option value="outflow">Outflow</option></select></label>
            <label><input name="confirm" type="checkbox" required /> I verified the bank statement entry</label>
            <button type="submit" className="primary">Record match</button>
          </form>
        </section>
        <section className="panel recent" id="acct-invoice" hidden>
          <h2>Create freight invoice</h2>
          <p id="acct-tax-info" className="notice"></p>
          <form id="acct-invoice-form">
            <div className="form-grid">
              <label>
                Billing type
                <select name="billingType">
                  <option value="regular">PAID / TO-PAY / CREDIT</option>
                  <option value="courier">COURIER</option>
                </select>
              </label>
              <label>
                Period from
                <input type="date" name="from" />
              </label>
              <label>
                Period to
                <input type="date" name="to" />
              </label>
              <label>
                Billing party<select name="partyId" required></select>
              </label>
              <label>
                Place of supply state code
                <input
                  name="placeOfSupply"
                  maxLength="2"
                  pattern="[0-9]{2}"
                  required
                />
              </label>
              <label>
                Delivery address
                <input name="deliveryAddress" required maxLength="250" />
              </label>
              <label>
                Payment terms
                <input name="terms" maxLength="300" />
              </label>
            </div>
            <p className="muted">
              Select unbilled bilties belonging to the billing party. PAID /
              TO-PAY / CREDIT describe booking terms, not collection proof.
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Select</th>
                    <th>Bilty</th>
                    <th>Mode</th>
                    <th>Destination</th>
                    <th>Goods</th>
                    <th>Freight (excl. GST)</th>
                  </tr>
                </thead>
                <tbody id="acct-bilties"></tbody>
              </table>
            </div>
            <p id="acct-invoice-total" className="notice"></p>
            <label>
              <input type="checkbox" name="confirm" required /> I confirm the
              billing party, tax treatment and selected freight items.
            </label>
            <button type="submit" className="primary">
              Post freight invoice
            </button>
          </form>
        </section>
        <section className="panel recent" id="acct-detail" hidden>
          <div className="panel-head">
            <h2 id="acct-detail-title"></h2>
            <button id="acct-detail-close" className="secondary" type="button">
              Close
            </button>
          </div>
          <p id="acct-detail-info"></p>
          <div id="acct-detail-content"></div>
          <div className="record-actions" id="acct-detail-actions"></div>
        </section>
      </section>
    </>
  );
}
function HrPage() {
  return (
    <>
      <section id="hr-page" hidden>
        <div className="heading">
          <div>
            <h1>HR &amp; Salary</h1>
            <p className="muted">
              Employee records, leave, attendance and payroll.
            </p>
          </div>
        </div>
        <section className="panel master-editor">
          <div className="form-grid">
            <label>
              Employee<select id="hr-employee"></select>
            </label>
            <label>
              Month
              <input id="hr-month" type="month" />
            </label>
            <label>
              Section<select id="hr-tab"></select>
            </label>
          </div>
          <p className="notice" id="hr-message" hidden role="status"></p>
        </section>
        <section className="panel recent" id="hr-content"></section>
      </section>
    </>
  );
}
function VendorPage() {
  return (
    <>
      <section id="vendor-page" hidden>
        <div className="heading">
          <div>
            <h1>Vendor Payment / वेंडर हिसाब</h1>
            <p className="muted">
              Monthly contract, trips, delivered bilty, held TO-PAY and payment
              records.
            </p>
          </div>
        </div>
        <p id="vendor-notice" className="notice" role="status" hidden></p>
        <section className="panel recent">
          <form id="vendor-select" className="form-grid">
            <label>
              Vendor<select name="vendor" required></select>
            </label>
            <label>
              Month
              <input name="month" type="month" required />
            </label>
            <button type="submit" className="primary">
              Open month
            </button>
          </form>
          <details>
            <summary>Add vendor</summary>
            <form id="vendor-add" className="form-grid">
              <label>
                Unique code
                <input name="code" required maxLength="40" />
              </label>
              <label>
                Name
                <input name="name" required maxLength="120" />
              </label>
              <label>
                Branch<select name="branchId" required></select>
              </label>
              <button type="submit" className="secondary">
                Save vendor
              </button>
            </form>
          </details>
        </section>
        <section id="vendor-terms-panel" className="panel recent" hidden>
          <h2>Approved monthly terms</h2>
          <p className="muted">
            Enter every agreed rate, using 0 only when explicitly agreed. Select
            daily/monthly included trips.
          </p>
          <form id="vendor-terms">
            <div className="form-grid">
              <label>
                Fixed monthly ₹
                <input
                  name="fixed"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </label>
              <label>
                Monthly deduction ₹
                <input
                  name="deduction"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </label>
              <label>
                Per delivered bilty ₹
                <input
                  name="perBilty"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </label>
              <label>
                Delivery locations (comma separated)
                <input name="locations" />
              </label>
            </div>
            <fieldset>
              <legend>Exclude courier families (explicit check)</legend>
              <div id="vendor-families" className="form-grid"></div>
            </fieldset>
            <h3>Trip rates</h3>
            <div id="vendor-trip-rules"></div>
            <button id="vendor-add-rule" type="button" className="secondary">
              + Route rate
            </button>
            <div className="form-actions">
              <button type="submit" className="primary">
                Approve terms
              </button>
            </div>
          </form>
        </section>
        <section id="vendor-work-panel" className="panel recent" hidden>
          <h2>Monthly activity</h2>
          <form id="vendor-trip-form" className="form-grid">
            <label>
              Trip date
              <input name="day" type="date" required />
            </label>
            <label>
              Route<select name="route" required></select>
            </label>
            <label>
              Trip count (0 removes)
              <input
                name="quantity"
                type="number"
                min="0"
                max="10000"
                step="1"
                required
              />
            </label>
            <button type="submit" className="secondary">
              Save trip count
            </button>
          </form>
          <form id="vendor-hold-form" className="form-grid">
            <label>
              Bilty No
              <input name="biltyNo" required maxLength="32" />
            </label>
            <label>
              Verified vendor receipt / reason
              <input name="note" maxLength="250" />
            </label>
            <label>
              Action
              <select name="action">
                <option value="assign">Assign held receipt</option>
                <option value="remove">Remove assignment</option>
              </select>
            </label>
            <button type="submit" className="secondary">
              Save hold
            </button>
          </form>
          <button id="vendor-preview" className="primary" type="button">
            Refresh settlement preview
          </button>
        </section>
        <section id="vendor-summary" className="panel recent" hidden>
          <h2 id="vendor-summary-title">Settlement</h2>
          <p id="vendor-summary-state" className="notice"></p>
          <div className="metrics" id="vendor-metrics"></div>
          <h3>Trip detail</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Route</th>
                  <th>Trips</th>
                </tr>
              </thead>
              <tbody id="vendor-trip-body"></tbody>
            </table>
          </div>
          <h3>Delivery detail</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Bilty</th>
                  <th>Location</th>
                  <th>Date</th>
                  <th>Courier family</th>
                </tr>
              </thead>
              <tbody id="vendor-delivery-body"></tbody>
            </table>
          </div>
          <h3>Verified held TO-PAY</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Bilty</th>
                  <th>Location</th>
                  <th>Mode</th>
                  <th>Actual ₹</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody id="vendor-hold-body"></tbody>
            </table>
          </div>
          <button id="vendor-finalize" className="primary" type="button" hidden>
            Finalize reviewed month
          </button>
          <section id="vendor-payment-panel" hidden>
            <h3>Accounting ledger / लेखा</h3>
            <p id="vendor-ledger-state" className="muted"></p>
            <button
              id="vendor-ledger-post"
              className="secondary"
              type="button"
              hidden
            >
              Post reviewed settlement to ledger
            </button>
            <p className="muted">
              Vendor-held receipts post to unallocated clearing, not income or
              an invoice. Reconcile separately. No money is transferred.
            </p>
            <h3>Recorded payments</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Amount</th>
                    <th>Mode</th>
                    <th>Reference</th>
                    <th>Accounting</th>
                  </tr>
                </thead>
                <tbody id="vendor-payment-body"></tbody>
              </table>
            </div>
            <form id="vendor-payment-form" className="form-grid">
              <label>
                Actual payment date
                <input name="day" type="date" required />
              </label>
              <label>
                Amount ₹
                <input
                  name="amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                />
              </label>
              <label>
                Mode
                <select name="mode">
                  <option>CASH</option>
                  <option>UPI</option>
                  <option>BANK</option>
                </select>
              </label>
              <label>
                Reference
                <input name="reference" required maxLength="200" />
              </label>
              <button className="secondary" type="submit">
                Record already-made payment
              </button>
            </form>
          </section>
        </section>
      </section>
    </>
  );
}
function StaffCashPage() {
  return (
    <>
      <section id="staff-cash-page" hidden>
        <div className="heading">
          <div>
            <p className="eyebrow">COLLECTION &amp; RECONCILIATION</p>
            <h1>Staff Cash / स्टाफ हिसाब</h1>
            <p className="muted">
              PAID booking and actual TO-PAY delivery collections; Cash, UPI,
              deposits and pending amount.
            </p>
          </div>
        </div>
        <section className="panel recent">
          <form id="staff-cash-filter">
            <div className="form-grid">
              <label>
                From date
                <input name="from" type="date" required />
              </label>
              <label>
                To date
                <input name="to" type="date" required />
              </label>
              <label id="staff-cash-branch-label">
                Branch<select name="branch"></select>
              </label>
              <label id="staff-cash-employee-label">
                Employee<select name="employee"></select>
              </label>
              <label>
                View
                <select name="view">
                  <option value="all">All entries</option>
                  <option value="pending">Pending amount only</option>
                  <option value="extra">Extra deposited</option>
                  <option value="review">Unrecorded collection</option>
                </select>
              </label>
            </div>
            <div className="form-actions">
              <button className="primary" type="submit">
                Show हिसाब
              </button>
            </div>
          </form>
          <p id="staff-cash-notice" className="notice" role="status" hidden></p>
        </section>
        <div className="metrics" id="staff-cash-metrics"></div>
        <section id="staff-cash-summary-panel" className="panel recent" hidden>
          <h2>Daily employee balance</h2>
          <p id="staff-cash-scope-note" className="muted"></p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Branch</th>
                  <th>Employee</th>
                  <th>Cash</th>
                  <th>UPI</th>
                  <th>Collected</th>
                  <th>Cash deposit</th>
                  <th>UPI deposit</th>
                  <th>Legacy unsplit</th>
                  <th>Deposited</th>
                  <th>Pending / Extra</th>
                  <th>Review</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="staff-cash-summary-body"></tbody>
            </table>
          </div>
          <p id="staff-cash-page-count" className="muted"></p>
        </section>
        <section id="staff-cash-detail" className="panel recent" hidden>
          <div className="panel-head">
            <h2 id="staff-cash-detail-title"></h2>
            <button
              id="staff-cash-close-detail"
              type="button"
              className="secondary"
            >
              Close
            </button>
          </div>
          <p className="muted">
            Only CASH / UPI are included. Pending collection method is never
            assumed; HOLD and SHOP CREDIT remain separate.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Bilty</th>
                  <th>Collection</th>
                  <th>Booking amount</th>
                  <th>Actual</th>
                  <th>Payment mode</th>
                  <th>Included</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="staff-cash-bilty-body"></tbody>
            </table>
          </div>
          <h2 className="manifest-subheading">Deposits</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Deposit date</th>
                  <th>Cash</th>
                  <th>UPI</th>
                  <th>Legacy unsplit</th>
                  <th>Note</th>
                  <th>Recorded by</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="staff-cash-deposit-body"></tbody>
            </table>
          </div>
          <button
            id="staff-cash-add-deposit"
            type="button"
            className="primary"
            hidden
          >
            + Record deposit / जमा
          </button>
        </section>
        <section id="staff-cash-deposit-editor" className="panel recent" hidden>
          <h2>Record deposit</h2>
          <p id="staff-cash-deposit-target" className="muted"></p>
          <form id="staff-cash-deposit-form">
            <div className="form-grid">
              <label>
                Deposit date
                <input name="depositDay" type="date" required />
              </label>
              <label>
                Cash (₹)
                <input
                  name="cash"
                  type="number"
                  min="0"
                  step="0.01"
                  defaultValue="0"
                  required
                />
              </label>
              <label>
                UPI (₹)
                <input
                  name="upi"
                  type="number"
                  min="0"
                  step="0.01"
                  defaultValue="0"
                  required
                />
              </label>
              <label>
                Note
                <input name="note" maxLength="250" />
              </label>
            </div>
            <div className="form-actions">
              <button
                type="button"
                id="staff-cash-cancel-deposit"
                className="secondary"
              >
                Cancel
              </button>
              <button type="submit" className="primary">
                Save deposit
              </button>
            </div>
          </form>
        </section>
        <section id="staff-cash-receipt-editor" className="panel recent" hidden>
          <h2>Review unrecorded collection</h2>
          <p id="staff-cash-receipt-target" className="muted"></p>
          <form id="staff-cash-receipt-form">
            <div className="form-grid">
              <label>
                Payment mode<select name="mode" required></select>
              </label>
              <label id="staff-cash-actual-label">
                Actual received (₹)
                <input type="number" name="actualAmount" min="0" step="0.01" />
              </label>
            </div>
            <div className="form-actions">
              <button
                id="staff-cash-cancel-receipt"
                type="button"
                className="secondary"
              >
                Cancel
              </button>
              <button type="submit" className="primary">
                Record actual collection
              </button>
            </div>
          </form>
        </section>
        <section id="staff-cash-paid-editor" className="panel recent" hidden>
          <h2>Owner-approved PAID freight correction</h2>
          <p id="staff-cash-paid-target" className="muted"></p>
          <p className="muted">
            Only unbilled, unmanifested booked PAID bilties. Original booking
            and receipt remain in audit history; do not use if already posted to
            accounting.
          </p>
          <form id="staff-cash-paid-form">
            <div className="form-grid">
              <label>
                Rate mode
                <select name="rateMode">
                  <option>NAG</option>
                  <option>WEIGHT</option>
                  <option>FIXED</option>
                </select>
              </label>
              <label>
                Corrected rate ₹
                <input name="rate" type="number" min="0" step="0.01" required />
              </label>
              <label>
                Other charges ₹
                <input
                  name="otherCharges"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </label>
              <label>
                Actual payment mode
                <select name="mode">
                  <option>CASH</option>
                  <option>UPI</option>
                </select>
              </label>
              <label>
                Reason
                <input name="reason" required minLength="3" maxLength="250" />
              </label>
              <label>
                <input type="checkbox" name="unpostedConfirmed" required />{" "}
                Verified: no corresponding invoice or manual accounting voucher
                exists.
              </label>
            </div>
            <p id="staff-cash-paid-preview" className="notice"></p>
            <div className="form-actions">
              <button
                id="staff-cash-paid-close"
                type="button"
                className="secondary"
              >
                Close
              </button>
              <button type="submit" className="primary">
                Approve booking and receipt correction
              </button>
            </div>
          </form>
          <h3>Original and corrected freight history</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Booking revision</th>
                  <th>Before</th>
                  <th>After</th>
                  <th>Reason</th>
                  <th>Approved by</th>
                </tr>
              </thead>
              <tbody id="staff-cash-paid-history"></tbody>
            </table>
          </div>
        </section>
        <section
          id="staff-cash-correction-editor"
          className="panel recent"
          hidden
        >
          <h2>Owner-approved correction</h2>
          <p id="staff-cash-correction-target" className="muted"></p>
          <p className="notice">
            Correct a mistaken original receipt or deposit only. Do not record a
            later HOLD collection as an earlier receipt.
          </p>
          <form id="staff-cash-correction-form">
            <div className="form-grid">
              <label id="staff-cash-correct-mode-label">
                Corrected payment mode<select name="mode"></select>
              </label>
              <label id="staff-cash-correct-amount-label">
                Corrected amount (₹)
                <input name="actualAmount" type="number" min="0" step="0.01" />
              </label>
              <label id="staff-cash-correct-cash-label">
                Corrected Cash deposit (₹)
                <input name="cash" type="number" min="0" step="0.01" />
              </label>
              <label id="staff-cash-correct-upi-label">
                Corrected UPI deposit (₹)
                <input name="upi" type="number" min="0" step="0.01" />
              </label>
              <label>
                Reason for correction
                <input name="reason" required minLength="3" maxLength="250" />
              </label>
            </div>
            <div className="form-actions">
              <button
                id="staff-cash-close-correction"
                type="button"
                className="secondary"
              >
                Cancel
              </button>
              <button type="submit" className="primary">
                Approve correction
              </button>
            </div>
          </form>
          <h2 className="manifest-subheading">Correction history</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Previous</th>
                  <th>Corrected</th>
                  <th>Reason</th>
                  <th>Approved by</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody id="staff-cash-correction-history"></tbody>
            </table>
          </div>
        </section>
      </section>
    </>
  );
}
function ReportsPage() {
  return (
    <>
      <section id="reports-page" hidden>
        <div className="heading">
          <div>
            <h1>Reports &amp; Analytics</h1>
            <p className="muted">
              Review operational performance and authorized financial reports.
            </p>
          </div>
        </div>
        <section className="panel master-editor">
          <form id="reports-form">
            <div className="form-grid">
              <label>
                Report<select name="type" required></select>
              </label>
              <label>
                Branch<select name="branch"></select>
              </label>
              <label>
                From date
                <input type="date" name="from" required />
              </label>
              <label>
                To date
                <input type="date" name="to" required />
              </label>
            </div>
            <div className="form-actions">
              <button className="primary" type="submit">
                Run report
              </button>
            </div>
          </form>
          <p id="reports-notice" className="notice" role="status" hidden></p>
        </section>
        <div id="reports-summary" className="metrics"></div>
        <section className="panel recent" id="reports-chart-panel" hidden>
          <h2 id="reports-chart-title"></h2>
          <div id="reports-chart"></div>
        </section>
        <section className="panel recent" id="reports-result" hidden>
          <div className="panel-head">
            <div>
              <h2 id="reports-title"></h2>
              <p id="reports-note" className="muted"></p>
            </div>
            <div className="record-actions">
              <a id="reports-csv" className="secondary" download>
                CSV / Excel
              </a>
              <a
                id="reports-pdf"
                className="secondary"
                target="_blank"
                rel="noopener"
              >
                Print PDF
              </a>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead id="reports-head"></thead>
              <tbody id="reports-body"></tbody>
            </table>
          </div>
          <p id="reports-count" className="muted"></p>
        </section>
      </section>
    </>
  );
}
function SecurityPage() {
  return (
    <>
      <section id="security-page" hidden>
        <div className="heading">
          <div>
            <h1>Security &amp; Backup</h1>
            <p className="muted">
              Owner access only. Manage encrypted backups, employee sessions and
              audit history.
            </p>
          </div>
        </div>
        <section className="panel master-editor">
          <label>
            Section
            <select id="security-tab">
              <option value="backups">Encrypted backups</option>
              <option value="sessions">Active sessions</option>
              <option value="messaging">Messaging setup</option><option value="identities">GitHub identities</option>
              <option value="audit">Activity &amp; audit logs</option>
            </select>
          </label>
          <p id="security-message" className="notice" role="status" hidden></p>
        </section>
        <section className="panel recent" id="security-content"></section>
      </section>
    </>
  );
}

const Forms = memo(function Forms() {
  return (
    <>
      <OperationsPage />
      <ManifestPage />
      <TrackingPage />
      <AccountingPage />
      <HrPage />
      <VendorPage />
      <StaffCashPage />
      <ReportsPage />
      <SecurityPage />
    </>
  );
});
export default function Panels({ page, employee, refresh }) {
  const controls = useRef(null);
  useLayoutEffect(() => {
    controls.current = install(employee);
    return () => controls.current.dispose();
  }, [employee]);
  useLayoutEffect(() => {
    controls.current.show(page);
  }, [page, employee, refresh]);
  return <Forms />;
}
