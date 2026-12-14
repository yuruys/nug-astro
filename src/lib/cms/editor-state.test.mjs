import assert from "node:assert/strict";
import test from "node:test";
import {
	canPublishCmsDraft,
	canSaveCmsDraft,
	getCmsSaveErrorState,
	getStableDraftSaveState,
} from "./editor-state.ts";

const readyForSave = {
	editorReady: true,
	saving: false,
	publishing: false,
	publicationInProgress: false,
	taxonomyLoading: false,
	taxonomyError: false,
	hasArticle: true,
	lockReady: true,
};

test("keeps an unsaved News date dirty and enables publishing after lock recovery", () => {
	const baseline = JSON.stringify({ articleDate: "" });
	const current = JSON.stringify({ articleDate: "2026-12-14" });
	const saveState = getStableDraftSaveState(baseline, current);
	const canSave = canSaveCmsDraft({ ...readyForSave, saveState });

	assert.equal(saveState, "dirty");
	assert.equal(canSave, true);
	assert.equal(canPublishCmsDraft(canSave, false, false), true);
});

test("restores saved state when the current form matches its baseline", () => {
	const snapshot = JSON.stringify({ articleDate: "2026-12-14" });

	assert.equal(getStableDraftSaveState(snapshot, snapshot), "saved");
});

test("does not enable publishing while the lock recovery state is loading", () => {
	const canSave = canSaveCmsDraft({
		...readyForSave,
		saveState: "loading",
	});

	assert.equal(canSave, false);
	assert.equal(canPublishCmsDraft(canSave, false, false), false);
});

test("classifies API lock and version conflicts by error code", () => {
	assert.equal(getCmsSaveErrorState(409, "lock_conflict"), "locked");
	assert.equal(getCmsSaveErrorState(409, "version_conflict"), "conflict");
	assert.equal(getCmsSaveErrorState(409, "state_conflict"), "conflict");
	assert.equal(getCmsSaveErrorState(409), "conflict");
});
