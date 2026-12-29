import React, { useState, useDeferredValue } from "react";
import { api, useData } from "../api/client.js";
import { useTranslation } from "../i18n/index.jsx";
export default function Masters({ employee, page, revision }) {
  const { t } = useTranslation();
  const branches = page === "Branches",
    path = branches ? "branches" : "employees",
    owner = employee.role === "owner";
  const { data, error } = useData(path, revision),
    options = useData(branches ? null : "branches", revision);
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState(""),
    [edit, setEdit] = useState(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const query = useDeferredValue(search.trim().toLowerCase());
  if (error || options.error)
    return <p role="alert">{error || options.error}</p>;
  if (!data || (!branches && !options.data)) return <p>{t("masters.loading")}</p>;
  const records = data[path].filter(
    (r) =>
      (!status || String(r.active) === status) &&
      Object.values(r).some((v) =>
        String(v ?? "")
          .toLowerCase()
          .includes(query),
      ),
  );
  const row = edit?.row,
    reset = edit?.reset;
  function open(row, reset = false) {
    setMessage("");
    setEdit({ row, reset });
  }
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const payload = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setMessage("");
    if (!reset) {
      payload.active = payload.active === "1";
      if (!branches) {
        payload.branchId = Number(payload.branchId);
        if (owner) {
          payload.accountantAllBranches =
            payload.role === "accountant" &&
            payload.accountantAllBranches === "1";
          if (payload.role === "accountant") payload.locationMode = "branch";
          payload.allowedLocations =
            payload.locationMode === "selected"
              ? payload.allowedLocations
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              : [];
        }
      }
    }
    try {
      const result = await api(
        path +
          (row ? "/" + encodeURIComponent(row.id) : "") +
          (reset ? "/reset-password" : ""),
        payload,
      );
      setEdit(null);
      setMessage(
        reset
          ? "Password reset."
          : branches
            ? "Branch saved."
            : "Employee saved · " + result.employee.id,
      );
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }
  const field = (
    label,
    name,
    value = "",
    max = 100,
    required = false,
    type = "text",
  ) => (
    <label>
      {label}
      <input
        name={name}
        type={type}
        required={required}
        maxLength={max}
        minLength={type === "password" ? 12 : undefined}
        autoComplete={type === "password" ? "new-password" : undefined}
        readOnly={name === "code" && !!row}
        defaultValue={value ?? ""}
      />
    </label>
  );
  const select = (label, name, value, choices) => (
    <label>
      {label}
      <select required name={name} defaultValue={String(value)}>
        {choices.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section>
      <div className="heading">
        <h1>{page}</h1>
        {(!branches || owner) && (
          <button className="primary" onClick={() => open(null)}>
            + Add {branches ? "branch" : "employee"}
          </button>
        )}
      </div>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {edit && (
        <form
          key={(row?.id || "new") + String(reset)}
          className="panel master-editor"
          onSubmit={submit}
        >
          <h2>
            {reset ? "Reset password" : row ? "Edit" : "Create"} {row?.id}
          </h2>
          <div className="form-grid">
            {!reset &&
              (branches ? (
                <>
                  {field("Branch code", "code", row?.code, 12, true)}
                  {field("Branch name", "name", row?.name, 100, true)}
                  {field("City", "city", row?.city, 80, true)}
                  {field("State", "state", row?.state, 80, true)}
                  {field("Address", "address", row?.address, 250)}
                  {field("Phone", "phone", row?.phone, 40)}
                </>
              ) : (
                <>
                  {field("Full name", "name", row?.name, 100, true)}
                  {field("Designation", "designation", row?.designation)}
                  {field(
                    "Primary OTP email or +91 phone",
                    "otpDestination",
                    row?.otp_destination,
                    150,
                    true,
                  )}
                  {field(
                    "Alternate contact",
                    "otpSecondary",
                    row?.otp_secondary,
                    150,
                  )}
                  {field(
                    "Joining date",
                    "joiningDate",
                    row?.joining_date,
                    12,
                    false,
                    "date",
                  )}
                  {select(
                    "Role",
                    "role",
                    row?.role || "staff",
                    owner
                      ? [
                          ["staff", "Staff"],
                          ["admin", "Admin"],
                          ["accountant", "Accountant"],
                        ]
                      : [["staff", "Staff"]],
                  )}
                  {owner && (
                    <>
                      {select(
                        "Accountant scope",
                        "accountantAllBranches",
                        row?.accountant_all_branches || 0,
                        [
                          [0, "Assigned branch"],
                          [1, "All branches"],
                        ],
                      )}
                      {select(
                        "Location access",
                        "locationMode",
                        row?.location_restricted ? "selected" : "branch",
                        [
                          ["branch", "Entire branch"],
                          ["selected", "Selected locations"],
                        ],
                      )}
                      {field(
                        "Allowed locations, comma separated",
                        "allowedLocations",
                        JSON.parse(row?.allowed_locations_json || "[]").join(
                          ", ",
                        ),
                        24000,
                      )}
                    </>
                  )}
                  {select("Assigned branch", "branchId", row?.branch_id || "", [
                    ["", "Select branch"],
                    ...options.data.branches
                      .filter((b) => b.active || b.id === row?.branch_id)
                      .map((b) => [b.id, b.name]),
                  ])}
                </>
              ))}
            {!branches &&
              (!row || reset) &&
              field(
                "Temporary password",
                "password",
                "",
                512,
                true,
                "password",
              )}
            {!reset &&
              select("Status", "active", row?.active ?? 1, [
                [1, "Active"],
                [0, "Inactive"],
              ])}
          </div>
          <div className="form-actions">
            <button type="button" disabled={busy} onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button className="primary" disabled={busy}>
              Save
            </button>
          </div>
        </form>
      )}
      <section className="panel">
        <div className="master-toolbar">
          <input
            aria-label="Search records"
            placeholder="Search records"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            <option value="1">Active</option>
            <option value="0">Inactive</option>
          </select>
          <span>{records.length} records</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {(branches
                  ? [
                      "Code",
                      "Branch",
                      "City / State",
                      "Phone",
                      "Status",
                      "Actions",
                    ]
                  : [
                      "Employee ID",
                      "Name / designation",
                      "Role",
                      "Branch",
                      "Joining date",
                      "Status",
                      "Actions",
                    ]
                ).map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id}>
                  {(branches
                    ? [r.code, r.name, [r.city, r.state].join(" / "), r.phone]
                    : [
                        r.id,
                        [r.name, r.designation].filter(Boolean).join(" · "),
                        r.role,
                        r.branch_name || "Company-wide",
                        r.joining_date,
                      ]
                  ).map((v, i) => (
                    <td key={i}>{v || "—"}</td>
                  ))}
                  <td>{r.active ? "Active" : "Inactive"}</td>
                  <td>
                    {(branches ? owner : r.role !== "owner") && (
                      <>
                        <button className="secondary" onClick={() => open(r)}>
                          Edit
                        </button>
                        {!branches && (
                          <button onClick={() => open(r, true)}>
                            Reset password
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}
