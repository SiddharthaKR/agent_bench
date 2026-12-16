import { t } from "../i18n.ts";
import { useEffect, useState } from "react";

interface ImagePreviewProps {
	folder: string;
	path: string;
	revision: number;
	onReload: () => void;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ImagePreview({ folder, path, revision, onReload }: ImagePreviewProps) {
	const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
	const [bytes, setBytes] = useState<number | null>(null);
	const [error, setError] = useState("");
	const src = `/api/file/raw?${new URLSearchParams({ folder, path, v: String(revision) })}`;

	useEffect(() => {
		let active = true;
		setDims(null);
		setBytes(null);
		setError("");
		const headUrl = `/api/file/raw?${new URLSearchParams({ folder, path, v: String(revision) })}`;
		void fetch(headUrl, { method: "HEAD" }).then((res) => {
			if (!active) return;
			if (!res.ok) throw new Error(`Could not load image (${res.status}).`);
			const len = Number(res.headers.get("content-length"));
			if (Number.isFinite(len) && len >= 0) setBytes(len);
		}).catch((err: unknown) => {
			if (active) setError(err instanceof Error ? err.message : String(err));
		});
		return () => { active = false; };
	}, [folder, path, revision]);

	// A workflow step or script may rewrite the image on disk: check its time every 2 s while it is open.
	useEffect(() => {
		let last: string | null = null;
		const timer = setInterval(() => {
			void fetch(src, { method: "HEAD" }).then((res) => {
				const stamp = res.ok ? `${res.headers.get("last-modified")}|${res.headers.get("content-length")}` : null;
				if (last !== null && stamp !== null && stamp !== last) onReload();
				if (stamp !== null) last = stamp;
			}).catch(() => {});
		}, 2000);
		return () => clearInterval(timer);
	}, [src, onReload]);

	return <>
		<div className="work-edit-heading">
			<span className="work-path">Previewing {path}</span>
			{dims && <span className="pill">{dims.w} × {dims.h} px</span>}
			{bytes !== null && <span className="pill">{formatBytes(bytes)}</span>}
			<button type="button" className="btn btn-ghost small work-save-hint" onClick={onReload}>{t("Reload")}</button>
		</div>
		<div className="work-image-preview">
			{error ? <p className="tone-bad work-padding">{error}</p>
				: <img src={src} alt={path} onLoad={(e) => { setError(""); setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }); }} onError={() => setError("Could not display image.")} />}
		</div>
	</>;
}
