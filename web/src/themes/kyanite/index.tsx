// SPDX-License-Identifier: MIT
// The "kyanite" desktop theme: a kiosk. Only the terminal (maximized, no
// title bar), the key bar and one thin status bar with a small menu
// (reboot, reset changes, safe mode, send files, export/import data).
// No Dock, no launcher, no phone-style panels.
import "./theme.css";
import { useEffect, useRef, useState } from "react";
import { KW } from "../../kw.ts";
import { useStore } from "../../store.ts";
import { uploadFiles } from "../../drop.ts";
import { CONSOLE_WIN } from "../../termtabs.ts";
import { wm } from "../../wm.ts";
import type { ThemeModule } from "../types.ts";

function KMark({ size = 18 }: { size?: number }) {
	return (
		<svg width={size} height={size * 0.85} viewBox="0 0 788 669" aria-hidden="true">
			<polygon points="0,0 178,0 178,224 0,398" fill="#1177f4" />
			<polygon points="457,0 760,0 488,268 180,268" fill="#55b8fd" />
			<polygon points="0,444 152,294 279,421 30,669 0,669" fill="#1480fb" />
			<polygon points="228,303 502,303 788,603 524,603" fill="#0566e0" />
		</svg>
	);
}

function sendFiles(): void {
	const input = document.createElement("input");
	input.type = "file";
	input.multiple = true;
	input.hidden = true;
	input.addEventListener("cancel", () => input.remove(), { once: true });
	input.addEventListener("change", () => {
		const files = [...(input.files ?? [])];
		input.remove();
		if (!files.length) return;
		void uploadFiles(files).then((paths) => {
			if (paths.length) KW.ui!.toast(`${paths.length === 1 ? paths[0]!.split("/").pop() : `${paths.length} files`} → ~/Downloads`);
		});
	}, { once: true });
	document.body.append(input);
	input.click();
}

function Bar() {
	const ui = KW.ui!;
	const label = useStore((s) => s.label);
	const [open, setOpen] = useState(false);
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
		const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
		addEventListener("pointerdown", away, true);
		addEventListener("keydown", esc);
		return () => { removeEventListener("pointerdown", away, true); removeEventListener("keydown", esc); };
	}, [open]);
	const run = (f: () => unknown) => () => { setOpen(false); void f(); };
	const safe = KW.config.root === "initramfs";
	const items: { id: string; text: string; hint?: string; danger?: boolean; f: () => unknown }[] = [
		{ id: "reboot", text: "Reboot", hint: "Restart the system; your changes stay", f: () => ui.confirmReboot() },
		{ id: "reset", text: "Reset all changes", hint: "Erase everything saved and start from the clean image", danger: true, f: () => ui.dataReset() },
		{ id: "safe", text: safe ? "Leave safe mode" : "Safe mode", hint: "Boot the plain image to repair a broken system", f: () => ui.safeModeToggle() },
		{ id: "send", text: "Send files…", hint: "Copy files from this device to ~/Downloads", f: sendFiles },
		{ id: "export", text: "Export data", hint: "Download your changes (/data)", f: () => ui.dataExport() },
		{ id: "import", text: "Import data…", f: () => ui.dataImport() },
		{ id: "diag", text: "Copy diagnostics", f: () => ui.copyDiagnostics() },
	];
	return (
		<header id="topbar" className="ky-bar" ref={box}>
			<span className="ky-brand"><KMark /><b>Kyanite Linux</b></span>
			<span className="ky-state" id="tb-status-label">{label}</span>
			<button type="button" id="ky-menu-btn" className="ky-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>Menu ▾</button>
			{open && (
				<div role="menu" className="ky-menu">
					{items.map((i) => (
						<button key={i.id} id={`ky-${i.id}`} role="menuitem" type="button" className={i.danger ? "danger" : ""} onClick={run(i.f)}>
							<span>{i.text}</span>{i.hint && <small>{i.hint}</small>}
						</button>
					))}
				</div>
			)}
		</header>
	);
}

/** Keeps the console as the one, maximized window (no title bar is drawn). */
function Extras() {
	useEffect(() => {
		const fit = () => wm.maximize(CONSOLE_WIN, true);
		fit();
		const t = setInterval(fit, 1500); // a late-opened window or a theme switch
		return () => clearInterval(t);
	}, []);
	return null;
}

const NoTitle = () => null;

export const theme: ThemeModule = {
	parts: { TopBar: Bar, Dock: null, Launcher: null, WindowTitle: NoTitle, Extras },
	scheme: "dark",
};
