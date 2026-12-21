import { useEffect, useState } from "react";
import { hasFolderBridge, pickFolder } from "../work/folder-bridge.ts";
import {
	applyStarterApi,
	defaultAnswersForStarter,
	fetchStarters,
	pickInitialStarter,
	summarizeDryRun,
	type StarterFileEntry,
	type StarterId,
	type StartersResponse,
} from "./starters.ts";
import { japanese, t } from "../i18n.ts";
import "./starters.css";

interface StarterDialogProps {
	mode: "setup" | "new-project";
	initialFolder: string;
	onClose: () => void;
	onApplied: (folder: string) => void;
}

export function StarterDialog({ mode, initialFolder, onClose, onApplied }: StarterDialogProps) {
	const [folder, setFolder] = useState(initialFolder);
	const [info, setInfo] = useState<StartersResponse | null>(null);
	const [selected, setSelected] = useState<StarterId>("vivado-new");
	const [answers, setAnswers] = useState<Record<string, string>>({});
	const [preview, setPreview] = useState<StarterFileEntry[] | null>(null);
	const [loading, setLoading] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		const target = folder.trim();
		if (!target) return;
		let cancelled = false;
		setLoading(true);
		setError("");
		setPreview(null);
		void fetchStarters(target).then((res) => {
			if (cancelled) return;
			setInfo(res);
			const nextId = pickInitialStarter(res.starters, res.suggested);
			setSelected(nextId);
			const found = res.starters.find((s) => s.id === nextId);
			if (found) setAnswers(defaultAnswersForStarter(found, res.detected));
		}).catch((err: unknown) => {
			if (!cancelled) setError(err instanceof Error ? err.message : String(err));
		}).finally(() => {
			if (!cancelled) setLoading(false);
		});
		return () => { cancelled = true; };
	}, [folder]);

	const activeStarter = info?.starters.find((s) => s.id === selected) ?? null;

	const chooseStarter = (id: StarterId) => {
		setSelected(id);
		setPreview(null);
		setError("");
		const found = info?.starters.find((s) => s.id === id);
		if (found) setAnswers(defaultAnswersForStarter(found, info?.detected));
	};

	const runPreview = async () => {
		if (!folder.trim()) return;
		setBusy(true);
		setError("");
		try {
			const res = await applyStarterApi(folder.trim(), selected, answers, true);
			setPreview(res.files);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const runApply = async () => {
		if (!folder.trim()) return;
		setBusy(true);
		setError("");
		try {
			await applyStarterApi(folder.trim(), selected, answers, false);
			onApplied(folder.trim());
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const summary = preview ? summarizeDryRun(preview) : null;

	return <div className="starter-backdrop" role="dialog" aria-modal="true" aria-label={t(mode === "setup" ? "Set up this project" : "New project")}>
		<div className="card starter-dialog">
			<div className="starter-head">
				<strong>{t(mode === "setup" ? "Set up this project" : "New project")}</strong>
				<button type="button" className="btn btn-ghost small" onClick={onClose}>{t("Close")}</button>
			</div>

			{mode === "new-project" && <div className="starter-folder-row">
				<label className="field" style={{ flex: 1 }}>
					<span className="label">{t("Folder")}</span>
					<input className="input mono small" value={folder} onChange={(e) => setFolder(e.target.value)} />
				</label>
				{hasFolderBridge() && <button type="button" className="btn small" onClick={() => {
					void pickFolder().then((chosen) => { if (chosen) setFolder(chosen); }).catch(() => {});
				}}>{t("Browse…")}</button>}
			</div>}

			{loading && <p className="small muted">{t("Inspecting folder…")}</p>}
			{info?.suggested && <div className="starter-detect small">
				<span className="pill ok">{t("Suggested:")} {info.suggested}</span>
				<span>{t(info.reason)}</span>
			</div>}

			{info && <div className="starter-list" role="radiogroup" aria-label={t("Starter")}>
				{info.starters.map((s) => (
					<button
						key={s.id}
						type="button"
						className={`btn starter-choice ${selected === s.id ? "btn-primary" : ""}`}
						aria-pressed={selected === s.id}
						onClick={() => chooseStarter(s.id)}
					>
						<span>{t(s.label)}</span>
					</button>
				))}
			</div>}

			{activeStarter && <p className="small muted">{t(activeStarter.summary)}</p>}

			{activeStarter && activeStarter.fields.length > 0 && <div className="starter-fields">
				{activeStarter.fields.map((field) => (
					<label key={field.name} className="field">
						<span className="label">{t(field.label)}</span>
						{field.kind === "select" ? (
							<select
								className="input small"
								value={answers[field.name] ?? field.defaultValue}
								onChange={(e) => { setAnswers((prev) => ({ ...prev, [field.name]: e.target.value })); setPreview(null); }}
							>
								{(field.options ?? []).map((opt) => (
									<option key={opt.value} value={opt.value}>{t(opt.label)}</option>
								))}
							</select>
						) : (
							<input
								className="input mono small"
								value={answers[field.name] ?? ""}
								placeholder={field.placeholder && t(field.placeholder)}
								onChange={(e) => { setAnswers((prev) => ({ ...prev, [field.name]: e.target.value })); setPreview(null); }}
							/>
						)}
					</label>
				))}
			</div>}

			{preview && <div className="starter-preview">
				<div className="small">
					{japanese
						? `作成するファイル：${summary?.toCreate ?? 0} 件${summary && summary.existing > 0 ? `（既存の ${summary.existing} 件はそのまま保持）` : ""}`
						: <>Will create {summary?.toCreate ?? 0} file(s)
							{summary && summary.existing > 0 ? `, keeping ${summary.existing} existing file(s) untouched.` : "."}</>}
				</div>
				<ul className="starter-file-list mono small">
					{preview.map((f) => (
						<li key={f.path}>
							<span>{f.path}</span>
							<span className={`pill ${f.status === "create" ? "ok" : ""}`}>{t(f.status === "create" ? "new" : "exists")}</span>
						</li>
					))}
				</ul>
			</div>}

			{error && <div className="small tone-bad" role="alert">{error}</div>}

			<div className="starter-actions">
				<button type="button" className="btn" disabled={busy || loading || !folder.trim()} onClick={() => void runPreview()}>
					{t("Preview files")}
				</button>
				<button type="button" className="btn btn-primary" disabled={busy || loading || !folder.trim()} onClick={() => void runApply()}>
					{t(preview ? "Confirm and write" : "Create files")}
				</button>
			</div>
		</div>
	</div>;
}
