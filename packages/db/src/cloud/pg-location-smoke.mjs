// Run the same complete location/manifest scenario against a fresh migrated
// disposable local PostgreSQL database, never a hosted or existing database.
process.env.TIMEX_TEST_POSTGRES = '1';
await import('../../../../tests/location-scope.test.js');
