// Only server-authored statements reach this adapter. Values remain bound parameters.
export function sql(text) {
  let index = 0;
  const ignore = /INSERT OR IGNORE/i.test(text);
  if (/INSERT INTO (courier_rates|vendor_contracts)/i.test(text))
    text = text.replace(
      "revision=revision+1",
      "revision=" + text.match(/INSERT INTO (\w+)/i)[1] + ".revision+1",
    );
  return (
    text
      .replace(/\bAS\s+([a-z][a-z0-9]*[A-Z][A-Za-z0-9]*)\b/g, (_,name)=>'AS "'+name+'"')
      .replace(
        "SET last_number=last_number+1 RETURNING",
        "SET last_number=invoice_sequences.last_number+1 RETURNING",
      )
      .replace(/INSERT OR IGNORE/i, "INSERT")
      .replace(
        /CASE WHEN typeof\((c\.)?bilty_no\) IN \('integer','real'\) THEN CAST\(CAST\(.*? END/g,
        "$1bilty_no",
      )
      .replace(/\(typeof\(bilty_no\).*? NOT GLOB '[^']+'\)/g, "true")
      .replace(
        /typeof\(bilty_no\) IN \('integer','real'\)/g,
        () => "bilty_no ~ '^[1-9][0-9]*$'",
      )
      .replaceAll(
        "CAST(bilty_no AS INTEGER)",
        () => "CASE WHEN bilty_no ~ '^[0-9]+$' THEN bilty_no::numeric END",
      )
      .replace(
        /json_extract\(([\w.]+),'\$\.([\w.]+)'\)/g,
        (_, col, key) =>
          "(" +
          col +
          "::jsonb #>> '{" +
          key.replaceAll(".", ",") +
          "}')" +
          (/^(mode|branch|name)$/.test(key) ? "" : "::bigint"),
      )
      .replace(
        /date\(([\w.]+),'\+0([35]):30'\)/gi,
        "(($1::timestamptz AT TIME ZONE 'UTC' + interval '$2 hours 30 minutes')::date)::text",
      )
      .replaceAll("date(?,'-6 days')", "(?::date - 6)::text")
      .replace(
        /date\(([\w.]+)\|\|'-01','\+1 month','-1 day'\)/g,
        "((($1||'-01')::date + interval '1 month -1 day')::date)::text",
      )
      .replace(
        /SUM\(((?:phase=|r\.resolved_at IS |m\.status[ =])(?:IN\([^)]*\)|[^()])*)\)/gi,
        "SUM(($1)::int)",
      )
      .replace(/(booked_on|invoice_date|::text|\)) day([,\s])/gi, "$1 AS day$2")
      .replaceAll(
        "json_group_array(location_name)",
        "json_agg(location_name)::text",
      )
      .replaceAll(
        "GROUP BY e.id ORDER BY e.name",
        "GROUP BY e.id,b.code ORDER BY e.name",
      )
      .replaceAll(
        "v.event='outscan',v.event='inscan'",
        "(v.event='outscan')::int,(v.event='inscan')::int",
      )
      .replaceAll(
        "GROUP BY day,b.id,l.actor_id",
        "GROUP BY day,b.id,l.actor_id,e.id",
      )
      .replaceAll(
        "GROUP BY d.branch_id,d.employee_id ORDER BY branch",
        "GROUP BY d.branch_id,d.employee_id,b.id,e.id ORDER BY branch",
      )
      .replaceAll(" ledgerVoucherId FROM", ' "ledgerVoucherId" FROM')
      .replaceAll("MAX(0,", "GREATEST(0,")
      .replace(/'([^']|'')*'|\?/g, (s) => (s === "?" ? "$" + ++index : s)) +
    (ignore ? " ON CONFLICT DO NOTHING" : "")
  );
}
