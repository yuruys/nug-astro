export type CmsSaveState =
	| "new"
	| "loading"
	| "saved"
	| "dirty"
	| "saving"
	| "failed"
	| "conflict"
	| "locked";

export function getStableDraftSaveState(
	baselineSnapshot: string,
	currentSnapshot: string,
): "saved" | "dirty" {
	return baselineSnapshot !== "" && baselineSnapshot !== currentSnapshot
		? "dirty"
		: "saved";
}

export function getCmsSaveErrorState(
	status: number,
	code?: string,
): "locked" | "conflict" | "failed" {
	if (status !== 409) return "failed";
	return code === "lock_conflict" ? "locked" : "conflict";
}

export interface CmsSaveEligibility {
	editorReady: boolean;
	saving: boolean;
	publishing: boolean;
	publicationInProgress: boolean;
	taxonomyLoading: boolean;
	taxonomyError: boolean;
	saveState: CmsSaveState;
	hasArticle: boolean;
	lockReady: boolean;
}

export function canSaveCmsDraft(eligibility: CmsSaveEligibility): boolean {
	return (
		eligibility.editorReady &&
		!eligibility.saving &&
		!eligibility.publishing &&
		!eligibility.publicationInProgress &&
		!eligibility.taxonomyLoading &&
		!eligibility.taxonomyError &&
		eligibility.saveState !== "conflict" &&
		eligibility.saveState !== "locked" &&
		eligibility.saveState !== "loading" &&
		(!eligibility.hasArticle || eligibility.lockReady)
	);
}

export function canPublishCmsDraft(
	canSave: boolean,
	publicationLoading: boolean,
	publicationAlreadySucceeded: boolean,
): boolean {
	return canSave && !publicationLoading && !publicationAlreadySucceeded;
}
