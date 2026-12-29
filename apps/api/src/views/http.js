import { reportCsv } from './report-csv.js';

export function json(res, status, data, headers = {}) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', ...headers});
  res.end(JSON.stringify(data));
}

export function reportFile(res, data, pdf) {
  const bytes = pdf ?? Buffer.from(reportCsv(data));
  const name = 'timex-' + data.type + '-' + data.from + '-' + data.to;
  res.writeHead(200, {
    'Content-Type':pdf ? 'application/pdf' : 'text/csv; charset=utf-8',
    'Content-Disposition':pdf ? 'inline; filename="'+name+'.pdf"' : 'attachment; filename="'+name+'.csv"',
    'Cache-Control':'no-store', 'Content-Length':bytes.length
  });
  res.end(bytes);
}
