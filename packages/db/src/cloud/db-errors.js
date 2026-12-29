// Only known availability errors are retryable from the user's perspective.
// Never automatically replay a write or an ambiguous COMMIT.
export function databaseError(code,message="Database operation failed"){
 const transient=typeof code==="string"&&(/^(08|53)/.test(code)||["55P03","57014","40001","40P01","57P01","57P02","57P03","TIMEX_DB_TIMEOUT","TIMEX_DB_WORKER"].includes(code));
 return Object.assign(Error(transient?"Database temporarily unavailable. Check the record before retrying.":message),{code,...(transient?{status:503}:{} )});
}
