import { t, type UiLanguage, uiLanguage } from "../i18n.ts";
import { isDirty, type TabDoc } from "./tabs.ts";

/**
 * REL3-G3: before a Factory task starts, let the editor's own save queue write every dirty tab, so the candidate
 * reads what the user sees. Returns why it must not start, or null. Never saves over a conflict or discards edits.
 */
export async function saveBeforeFactory(file: { tabs: () => readonly TabDoc[]; flush: () => Promise<void> }, language: UiLanguage = uiLanguage): Promise<string | null> {
	const conflict = file.tabs().find((tab) => tab.conflict && isDirty(tab));
	if (conflict) return `${conflict.path}${t(" changed on disk while it had unsaved edits. Resolve that first; the factory task did not start.", language)}`;
	// A second pass catches edits typed while the first save ran.
	for (let pass = 0; pass < 2 && file.tabs().some(isDirty); pass++) {
		try { await file.flush(); }
		catch (error) { return `${t("Saving failed, so the factory task did not start:", language)} ${error instanceof Error ? error.message : String(error)}`; }
	}
	const left = file.tabs().find(isDirty);
	return left ? `${left.path}${t(" still has unsaved edits, so the factory task did not start. Save it, then send again.", language)}` : null;
}
