import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { fetchGitDiff } from "./git.ts";
import { isNetResultPath } from "./net-results.ts";
import { activateTab, closeTab, emptyTabs, isDirty, isImagePath, leavingUnsaved, openTab, type TabDoc, type TabState } from "./tabs.ts";

export function useFile(folder: string, report: (error: unknown) => void) {
	const [state, setState] = useState<TabState>(emptyTabs);
	const current = useRef<TabState>(state);
	const folderRef = useRef(folder);
	folderRef.current = folder;
	const queue = useRef(Promise.resolve());
	const request = useRef(0);
	const reportRef = useRef(report);
	reportRef.current = report;

	const publish = useCallback((next: TabState | ((prev: TabState) => TabState)) => {
		const resolved = typeof next === "function" ? next(current.current) : next;
		current.current = resolved;
		setState(resolved);
	}, []);

	const document = state.tabs.find((t) => t.path === state.active) ?? null;

	const saveTab = useCallback((targetPath?: string) => {
		const doc = targetPath
			? current.current.tabs.find((t) => t.path === targetPath)
			: current.current.tabs.find((t) => t.path === current.current.active);
		const targetFolder = doc?.folder;
		const operation = queue.current.then(async () => {
			if (!doc || targetFolder === undefined || !isDirty(doc)) return;
			await api.writeFile(targetFolder, doc.path, doc.text);
			if (folderRef.current !== targetFolder) return;
			publish((prev) => ({
				...prev,
				tabs: prev.tabs.map((t) => t.path === doc.path && t.text === doc.text ? { ...t, saved: doc.text } : t),
			}));
		});
		queue.current = operation.catch(() => {});
		return operation;
	}, [publish]);

	const flush = useCallback(async () => {
		const dirty = current.current.tabs.filter(isDirty);
		await Promise.all(dirty.map(tab => saveTab(tab.path)));
		await queue.current;
	}, [saveTab]);

	const saveLeaving = useCallback((next: string) => {
		const leaving = leavingUnsaved(current.current, next);
		if (leaving) void saveTab(leaving).catch(reportRef.current);
	}, [saveTab]);

	const open = useCallback(async (path: string, options?: { replaceActive?: boolean }) => {
		const previous = current.current.active;
		const version = ++request.current;
		if (options?.replaceActive && previous && previous !== path) {
			const doc = current.current.tabs.find(t => t.path === previous);
			try { if (doc && !doc.conflict) await saveTab(previous); }
			catch (error) { reportRef.current(error); return; }
		} else saveLeaving(path);
		if (version !== request.current || folder !== folderRef.current) return;
		const replacement = () => {
			const doc = current.current.tabs.find(t => t.path === previous);
			return options?.replaceActive && current.current.active === previous && (!doc || (!doc.conflict && !isDirty(doc)))
				? options : undefined;
		};
		const match = /^(.*\.vcd)(?:#t=(\d+(?:\.\d+)?))?$/i.exec(path);
		if (match) {
			path = match[1]!;
			const focus = match[2] ? Number(match[2]) : undefined;
			publish(prev => {
				const next = openTab(prev,{folder,path,kind:"wave",text:"",saved:"",conflict:false,focus}, replacement());
				return focus === undefined ? next : {...next,tabs:next.tabs.map(t=>t.path===path ? {...t,focus,revision:(t.revision ?? 0)+1} : t)};
			});
			return;
		}
		if (current.current.tabs.some((t) => t.path === path)) {
			publish((prev) => replacement()
				? openTab(prev, prev.tabs.find((tab) => tab.path === path)!, replacement())
				: activateTab(prev, path));
			return;
		}
		if (isImagePath(path)) {
			const doc: TabDoc = { folder, path, text: "", saved: "", conflict: false, kind: "image", revision: 0 };
			publish((prev) => openTab(prev, doc, replacement()));
			return;
		}
		try {
			const result = await api.readFile(folder, path);
			if (version !== request.current || folder !== folderRef.current) return;
			const doc: TabDoc = { folder, path, text: result.text, saved: result.text, conflict: false, ...(isNetResultPath(path) ? { kind: "netResult" as const } : {}) };
			publish((prev) => openTab(prev, doc, replacement()));
		} catch (error) { reportRef.current(error); }
	}, [folder, publish, saveLeaving]);

	const openDiff = useCallback(async (filePath: string) => {
		const tabPath = `diff:${filePath}`;
		saveLeaving(tabPath);
		const version = ++request.current;
		try {
			const result = await fetchGitDiff(folder, filePath);
			if (version !== request.current || folder !== folderRef.current) return;
			const doc: TabDoc = { folder, path: tabPath, diffTarget: result.path, text: result.diff, saved: result.diff, conflict: false, kind: "diff" };
			publish((prev) => {
				if (prev.tabs.some((t) => t.path === tabPath)) {
					return { tabs: prev.tabs.map((t) => t.path === tabPath ? doc : t), active: tabPath };
				}
				return openTab(prev, doc);
			});
		} catch (error) { reportRef.current(error); }
	}, [folder, publish, saveLeaving]);

	const activate = useCallback((path: string) => {
		saveLeaving(path);
		publish((prev) => activateTab(prev, path));
	}, [publish, saveLeaving]);

	const close = useCallback((path: string) => {
		publish((prev) => closeTab(prev, path));
	}, [publish]);

	const changed = useCallback(async (path: string) => {
		const doc = current.current.tabs.find((t) => t.path === path);
		if (!doc) return;
		if (doc.kind === "image" || doc.kind === "wave") {
			publish((prev) => ({
				...prev,
				tabs: prev.tabs.map((t) => t.path === path ? { ...t, revision: (t.revision ?? 0) + 1 } : t),
			}));
			return;
		}
		if (isDirty(doc)) {
			publish((prev) => ({
				...prev,
				tabs: prev.tabs.map((t) => t.path === path ? { ...t, conflict: true } : t),
			}));
			return;
		}
		try {
			const targetFolder = folderRef.current;
			const result = await api.readFile(targetFolder, path);
			if (folderRef.current !== targetFolder) return;
			publish((prev) => ({
				...prev,
				tabs: prev.tabs.map((t) => {
					if (t.path !== path) return t;
					if (isDirty(t)) return { ...t, conflict: true };
					return { ...t, text: result.text, saved: result.text, conflict: false };
				}),
			}));
		} catch (error) { reportRef.current(error); }
	}, [publish]);

	const reload = useCallback(async () => {
		const doc = current.current.tabs.find((t) => t.path === current.current.active);
		if (!doc) return;
		if (doc.kind === "image" || doc.kind === "wave") {
			publish((prev) => ({
				...prev,
				tabs: prev.tabs.map((t) => t.path === doc.path ? { ...t, revision: (t.revision ?? 0) + 1 } : t),
			}));
			return;
		}
		const version = ++request.current;
		try {
			await queue.current;
			const result = await api.readFile(folderRef.current, doc.path);
			if (version === request.current) {
				publish((prev) => ({
					...prev,
					tabs: prev.tabs.map((t) => t.path === doc.path ? { ...t, text: result.text, saved: result.text, conflict: false } : t),
				}));
			}
		} catch (error) { reportRef.current(error); }
	}, [publish]);

	useEffect(() => {
		if (!document || !isDirty(document)) return;
		const timer = window.setTimeout(() => { void saveTab(document.path).catch(reportRef.current); }, 1200);
		return () => window.clearTimeout(timer);
	}, [document, saveTab]);

	useEffect(() => {
		return () => {
			++request.current;
			void flush().catch(reportRef.current);
			publish(emptyTabs());
		};
	}, [folder, publish, flush]);

	useEffect(() => {
		const leave = (event: BeforeUnloadEvent) => {
			if (current.current.tabs.some(isDirty)) {
				void flush().catch(reportRef.current);
				event.preventDefault();
				event.returnValue = "";
			}
		};
		window.addEventListener("beforeunload", leave);
		return () => window.removeEventListener("beforeunload", leave);
	}, [flush]);

	return {
		tabs: state.tabs,
		active: state.active,
		document,
		open,
		openDiff,
		activate,
		close,
		save: saveTab,
		flush,
		/** The tabs as they are now, not as of the last render (REL3-G3). */
		tabsNow: () => current.current.tabs,
		changed,
		reload,
		edit: (text: string) => {
			publish((prev) => ({
				...prev,
				tabs: prev.tabs.map((t) => t.path === prev.active ? { ...t, text } : t),
			}));
		},
	};
}
