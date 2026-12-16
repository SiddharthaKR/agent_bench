import { t } from "../i18n.ts";
// Right-click menu on the file tree, like an editor's explorer: new file or folder, rename, delete,
// and Generate on register-map YAML files (/api/regmap).
import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { api } from "../api.ts";

type Action = "newFile" | "newFolder" | "rename" | "delete" | "generate";

interface MenuState {
	x: number;
	y: number;
	/** The row that was right-clicked; undefined for empty space (the project folder itself). */
	target?: { path: string; directory: boolean };
	regmap: boolean;
	action?: Action;
	value: string;
	busy: boolean;
}

const parentOf = (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const join = (dir: string, name: string) => dir ? `${dir}/${name}` : name;

/** Folder that New File / New Folder create in: the clicked folder, the clicked file's folder, or the project. */
export function createBase(target: MenuState["target"]): string {
	if (!target) return "";
	return target.directory ? target.path : parentOf(target.path);
}

export function FileMenu({
	folder,
	refresh,
	report,
	onCreated,
	beforeChange,
	onMoved,
	children,
}: {
	folder: string;
	refresh: () => void | Promise<void>;
	report: (error: unknown) => void;
	/** A new file was made: open it. */
	onCreated?: (path: string) => void;
	/** Runs before a rename or delete, to save open edits. */
	beforeChange?: () => Promise<void>;
	/** A path was renamed (to is set) or deleted (to is undefined): fix open tabs. */
	onMoved?: (from: string, to?: string) => void;
	children: ReactNode;
}) {
	const [menu, setMenu] = useState<MenuState>();
	const box = useRef<HTMLDivElement>(null);
	const serial = useRef(0);

	useEffect(() => {
		const close = (event: Event) => {
			if (box.current?.contains(event.target as Node)) return;
			serial.current++;
			setMenu(undefined);
		};
		const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { serial.current++; setMenu(undefined); } };
		document.addEventListener("mousedown", close);
		document.addEventListener("keydown", escape);
		return () => {
			serial.current++;
			document.removeEventListener("mousedown", close);
			document.removeEventListener("keydown", escape);
		};
	}, [folder]);

	function handleContextMenu(event: MouseEvent<HTMLDivElement>): void {
		if (box.current?.contains(event.target as Node)) return;
		event.preventDefault();
		const row = (event.target as Element).closest<HTMLButtonElement>("button[title]");
		const target = row?.title ? { path: row.title, directory: row.hasAttribute("aria-expanded") } : undefined;
		const requestId = ++serial.current;
		const x = Math.max(4, Math.min(event.clientX, window.innerWidth - 268));
		const y = Math.max(4, Math.min(event.clientY, window.innerHeight - 220));
		setMenu({ x, y, ...(target ? { target } : {}), regmap: false, value: "", busy: false });
		if (target && !target.directory && /\.ya?ml$/i.test(target.path)) {
			void api.readFile(folder, target.path)
				.then(({ text }) => {
					if (requestId === serial.current && /^registers:\s*(?:#.*)?$/m.test(text)) setMenu((m) => m && { ...m, regmap: true });
				})
				.catch(() => { /* not readable as text: no Generate item */ });
		}
	}

	function choose(action: Action): void {
		setMenu((m) => m && {
			...m,
			action,
			value: action === "rename" && m.target ? nameOf(m.target.path) : action === "generate" ? "regmap_out" : "",
		});
	}

	async function run(event?: FormEvent): Promise<void> {
		event?.preventDefault();
		if (!menu?.action || menu.busy) return;
		const { action, target } = menu;
		const value = menu.value.trim().replace(/\\/g, "/");
		if (action !== "delete" && !value) return;
		setMenu({ ...menu, busy: true });
		try {
			if (action === "newFile" || action === "newFolder") {
				const made = await api.createEntry(folder, join(createBase(target), value), action === "newFolder");
				await refresh();
				if (action === "newFile") onCreated?.(made.path);
			} else if (action === "rename" && target) {
				await beforeChange?.();
				const moved = await api.renameEntry(folder, target.path, join(parentOf(target.path), value));
				await refresh();
				onMoved?.(target.path, moved.path);
			} else if (action === "delete" && target) {
				await api.deleteEntry(folder, target.path);
				onMoved?.(target.path);
				await refresh();
			} else if (action === "generate" && target) {
				const response = await fetch("/api/regmap", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ folder, path: target.path, out_dir: value }),
				});
				if (!response.ok) throw Error((await response.json()).error);
				await refresh();
			}
			setMenu(undefined);
		} catch (error) {
			report(error);
			setMenu((m) => m && { ...m, busy: false });
		}
	}

	const where = menu ? createBase(menu.target) || "the project folder" : "";
	const prompt: Record<Exclude<Action, "delete">, string> = {
		newFile: `New file in ${where}`,
		newFolder: `New folder in ${where}`,
		rename: "Rename to",
		generate: "Output folder within the project",
	};

	return (
		<div className="work-file-menu-area" onContextMenu={handleContextMenu}>
			{children}
			{menu && (
				<div ref={box} className="settings-menu work-file-menu" role="menu" aria-label={t("File actions")} style={{ left: menu.x, top: menu.y }}>
					{!menu.action && <>
						{menu.target && <div className="settings-head" title={menu.target.path}>{nameOf(menu.target.path)}</div>}
						<button type="button" className="settings-item btn btn-ghost" role="menuitem" onClick={() => choose("newFile")}>{t("New File…")}</button>
						<button type="button" className="settings-item btn btn-ghost" role="menuitem" onClick={() => choose("newFolder")}>{t("New Folder…")}</button>
						{menu.target && <>
							<button type="button" className="settings-item btn btn-ghost" role="menuitem" onClick={() => choose("rename")}>{t("Rename…")}</button>
							<button type="button" className="settings-item btn btn-ghost tone-bad" role="menuitem" onClick={() => choose("delete")}>{t("Delete")}</button>
						</>}
						{menu.regmap && <button type="button" className="settings-item btn btn-ghost" role="menuitem" onClick={() => choose("generate")}>Generate register map…</button>}
					</>}
					{menu.action === "delete" && menu.target && <div className="work-file-menu-form">
						<div className="small">{t("Delete")} <strong>{menu.target.path}</strong>{menu.target.directory ? " and everything in it" : ""}{t("? This cannot be undone.")}</div>
						<div className="work-actions">
							<button type="button" className="btn btn-primary" disabled={menu.busy} autoFocus onClick={() => void run()}>{t("Delete")}</button>
							<button type="button" className="btn btn-ghost" onClick={() => setMenu(undefined)}>{t("Cancel")}</button>
						</div>
					</div>}
					{menu.action && menu.action !== "delete" && <form className="work-file-menu-form" onSubmit={(e) => void run(e)}>
						<label className="small">{prompt[menu.action]}
							<input className="input mono" autoFocus value={menu.value} disabled={menu.busy}
								aria-label={prompt[menu.action]}
								onFocus={(e) => { if (menu.action === "rename") { const dot = e.target.value.lastIndexOf("."); e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length); } }}
								onChange={(e) => setMenu({ ...menu, value: e.target.value })} />
						</label>
						<div className="work-actions">
							<button type="submit" className="btn btn-primary" disabled={menu.busy || !menu.value.trim()}>{menu.action === "rename" ? t("Rename") : menu.action === "generate" ? "Generate" : t("Create")}</button>
							<button type="button" className="btn btn-ghost" onClick={() => setMenu(undefined)}>{t("Cancel")}</button>
						</div>
					</form>}
				</div>
			)}
		</div>
	);
}
