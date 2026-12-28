// TimeX operational day: 02:00 IST through the following 01:59:59 IST.
// Store real UTC event timestamps separately; only the operational date shifts.
const format = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
});
export function businessDate(at = new Date()) {
  return format.format(new Date(new Date(at).getTime() - 2 * 60 * 60 * 1000));
}
// IST is a fixed UTC+05:30; subtracting the 2-hour cutoff gives UTC+03:30.
export const businessDateSql = field => `date(${field},'+03:30')`;
