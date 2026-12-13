import { runCmsPublisher } from "./publisher";

interface CmsPublisherEnvironment {
	CMS_DB: D1Database;
	GITHUB_TOKEN: string;
}

interface ScheduledEvent {
	cron: string;
	scheduledTime: number;
}

interface ExecutionContext {
	waitUntil(promise: Promise<unknown>): void;
}

export default {
	scheduled(
		_event: ScheduledEvent,
		env: CmsPublisherEnvironment,
		context: ExecutionContext,
	): void {
		context.waitUntil(runCmsPublisher(env));
	},
};
