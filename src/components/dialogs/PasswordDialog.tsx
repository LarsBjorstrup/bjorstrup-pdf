import { useRef, useState } from "react";
import { Modal } from "../Modal";

interface PasswordDialogProps {
  name: string;
  reason: "need" | "incorrect";
  checking: boolean;
  onSubmit(password: string): void;
  onCancel(): void;
}

export function PasswordDialog({ name, reason, checking, onSubmit, onCancel }: PasswordDialogProps) {
  const [password, setPassword] = useState("");
  const input = useRef<HTMLInputElement>(null);
  return (
    <Modal
      title="Password required"
      onCancel={onCancel}
      initialFocus={input}
      describedBy="password-desc"
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="submit" form="password-form" className="btn primary" disabled={!password || checking}>
            {checking ? "Unlocking…" : "Open"}
          </button>
        </>
      }
    >
      <form id="password-form" onSubmit={(e) => { e.preventDefault(); if (password && !checking) onSubmit(password); }}>
        <p id="password-desc">“{name}” is protected. Enter its password to open it.</p>
        {reason === "incorrect" && <p className="form-error" role="alert">Incorrect password, try again.</p>}
        <label className="field">
          <span>Password</span>
          <input ref={input} type="password" autoComplete="off" value={password} disabled={checking}
            onChange={(e) => setPassword(e.currentTarget.value)} />
        </label>
        <p className="muted small">The password is kept in memory only while the document is open.</p>
      </form>
    </Modal>
  );
}
