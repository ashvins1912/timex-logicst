export const modules = [
  ["Dashboard", "▦", "Company operations overview"],
  [
    "Bilty booking",
    "▤",
    "NAG, weight and fixed-rate bookings; temporary offline IDs and company-wide final numbers.",
  ],
  ["Manifest", "⇄", "Vehicle manifests, dispatch and PDF printing."],
  ["Tracking", "◎", "Consignment tracking and delivery updates."],
  [
    "Staff Cash",
    "₹",
    "Cash and UPI collected, deposits and pending amount by staff and date.",
  ],
  ["Branches", "⌂", "Create, view and manage company branches."],
  ["Party Master", "▣", "Consignor and consignee records."],
  ["Credit Rate Master", "₹", "Party-wise location and minimum freight rates."],
  ["Vehicle Master", "▰", "Branch fleet and vehicle capacity."],
  [
    "Employee Master",
    "♙",
    "Employee IDs, branch assignment, role and account status.",
  ],
  [
    "Accounts",
    "₹",
    "Double-entry accounts, ledgers, receipts, payments and reconciliations.",
  ],
  ["GST billing", "▧", "GST invoices and compliance reports."],
  [
    "Vendor Payment",
    "₹",
    "Vendor monthly contracts, trips, deliveries and settlement.",
  ],
  ["HR & salary", "♙", "Employee records, attendance and salary management."],
  ["Approvals", "✓", "Owner-approved changes to bookings and audit trails."],
  ["Reports", "▥", "Operational and financial reports with graphs."],
  [
    "Workbook Data",
    "⊞",
    "One-time preset Excel workbook: bookings, routes, GPS, attendance and archive.",
  ],
  [
    "Fleet & GPS",
    "◎",
    "WheelsEye GPS integration, live vehicle tracking and geofence checkpoints.",
  ],
  [
    "Deploy & Migrations",
    "⇄",
    "Retain/Fresh deploy mode, SQL snapshots, preflight checks and migrations.",
  ],
  [
    "Security & backup",
    "⚿",
    "Encrypted backups, session control and audit logs.",
  ],
  ["My password", "⚿", "Manage your login password."],
];
export function available(name, profile) {
  if (!profile) return false;
  if (profile.must_change_password) return name === "My password";
  if (profile.role === "accountant")
    return ["GST billing", "My password"].includes(name);
  if (profile.location_restricted === 1)
    return [
      "Dashboard",
      "Bilty booking",
      "Manifest",
      "Tracking",
      "Approvals",
      "Reports",
      "HR & salary",
      "My password",
      ...(profile.role === "staff" ? ["Staff Cash"] : []),
    ].includes(name);
  if (["Fleet & GPS", "Deploy & Migrations"].includes(name))
    return ["owner", "admin"].includes(profile.role);
  if (
    [
      "Accounts",
      "GST billing",
      "Credit Rate Master",
      "Security & backup",
      "Vendor Payment",
    ].includes(name)
  )
    return profile.role === "owner";
  return (
    !["Branches", "Employee Master"].includes(name) ||
    ["owner", "admin"].includes(profile.role)
  );
}
