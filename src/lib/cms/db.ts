/** Cloudflare D1 binding dedicated to CMS data. */
export interface CmsDatabaseEnv {
	CMS_DB: D1Database;
}

/** Return the CMS database binding from a Pages Functions environment. */
export function getCmsDatabase(env: CmsDatabaseEnv): D1Database {
	return env.CMS_DB;
}
