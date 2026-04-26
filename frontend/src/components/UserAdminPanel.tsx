import type { FormEvent } from "react";
import { useState } from "react";
import useSWR from "swr";
import { apiDelete, apiGet, apiPatch, apiPost } from "../api";

type Row = {
  id: string;
  email: string;
  username: string;
  first_name: string;
  last_name: string;
  organization: string;
  is_reserved_admin: boolean;
  is_admin: boolean;
  is_active: boolean;
  subscription_tier: string;
  premium_expires_at: string | null;
  premium_active: boolean;
  created_at: string | null;
};

const TIERS = ["free", "premium"] as const;
const PREMIUM_DURATIONS = [30, 60, 90, 365] as const;

export function UserAdminPanel() {
  const { data, error, isLoading, mutate } = useSWR<Row[]>("/api/admin/users", apiGet);
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [organization, setOrganization] = useState("");
  const [password, setPassword] = useState("");
  const [createPremiumDays, setCreatePremiumDays] = useState<number>(30);
  const [grantAdmin, setGrantAdmin] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowPremiumDays, setRowPremiumDays] = useState<Record<string, number>>({});
  const [passwordModal, setPasswordModal] = useState<{
    open: boolean;
    userId: string;
    email: string;
    password: string;
    confirm: string;
    reveal: boolean;
    err: string | null;
    busy: boolean;
  }>({
    open: false,
    userId: "",
    email: "",
    password: "",
    confirm: "",
    reveal: false,
    err: null,
    busy: false,
  });
  const [profileModal, setProfileModal] = useState<{
    open: boolean;
    userId: string;
    email: string;
    username: string;
    firstName: string;
    lastName: string;
    organization: string;
    err: string | null;
    busy: boolean;
  }>({
    open: false,
    userId: "",
    email: "",
    username: "",
    firstName: "",
    lastName: "",
    organization: "",
    err: null,
    busy: false,
  });

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      await apiPost("/api/admin/users", {
        email: email.trim(),
        username: username.trim(),
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        organization: organization.trim(),
        password,
        is_admin: grantAdmin,
        premium_days: createPremiumDays,
      });
      const idLabel = username.trim() || email.trim();
      setMsg(`Created ${grantAdmin ? "administrator " : ""}premium account for ${idLabel} (${createPremiumDays} days).`);
      setEmail("");
      setUsername("");
      setFirstName("");
      setLastName("");
      setOrganization("");
      setPassword("");
      setCreatePremiumDays(30);
      setGrantAdmin(false);
      void mutate();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function patchUser(id: string, body: Record<string, unknown>, okMsg: string) {
    setErr(null);
    setMsg(null);
    setRowBusy(id);
    try {
      await apiPatch(`/api/admin/users/${id}`, body);
      setMsg(okMsg);
      void mutate();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Request failed");
    } finally {
      setRowBusy(null);
    }
  }

  async function deleteUser(id: string, label: string) {
    if (!window.confirm(`Permanently delete account ${label}? This cannot be undone.`)) return;
    setErr(null);
    setMsg(null);
    setRowBusy(id);
    try {
      await apiDelete(`/api/admin/users/${id}`);
      setMsg(`Removed ${label}.`);
      void mutate();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Request failed");
    } finally {
      setRowBusy(null);
    }
  }

  function openPasswordModal(id: string, label: string) {
    setPasswordModal({
      open: true,
      userId: id,
      email: label,
      password: "",
      confirm: "",
      reveal: false,
      err: null,
      busy: false,
    });
  }

  function closePasswordModal() {
    if (passwordModal.busy) return;
    setPasswordModal((prev) => ({ ...prev, open: false }));
  }

  function openProfileModal(u: Row) {
    setProfileModal({
      open: true,
      userId: u.id,
      email: u.email || "",
      username: u.username || "",
      firstName: u.first_name || "",
      lastName: u.last_name || "",
      organization: u.organization || "",
      err: null,
      busy: false,
    });
  }

  function closeProfileModal() {
    if (profileModal.busy) return;
    setProfileModal((prev) => ({ ...prev, open: false }));
  }

  async function submitProfileUpdate(e: FormEvent) {
    e.preventDefault();
    const nextEmail = profileModal.email.trim();
    const nextUsername = profileModal.username.trim();
    const nextFirst = profileModal.firstName.trim();
    const nextLast = profileModal.lastName.trim();
    if (!nextEmail || !nextUsername || !nextFirst || !nextLast) {
      setProfileModal((prev) => ({ ...prev, err: "Email, username, first name, and last name are required." }));
      return;
    }
    setProfileModal((prev) => ({ ...prev, busy: true, err: null }));
    setErr(null);
    setMsg(null);
    try {
      await apiPatch(`/api/admin/users/${profileModal.userId}`, {
        email: nextEmail,
        username: nextUsername,
        first_name: nextFirst,
        last_name: nextLast,
        organization: profileModal.organization.trim(),
      });
      setMsg(`Updated profile for ${nextEmail}.`);
      void mutate();
      setProfileModal({
        open: false,
        userId: "",
        email: "",
        username: "",
        firstName: "",
        lastName: "",
        organization: "",
        err: null,
        busy: false,
      });
    } catch (ex) {
      setProfileModal((prev) => ({ ...prev, err: ex instanceof Error ? ex.message : "Profile update failed", busy: false }));
    }
  }

  async function submitPasswordReset(e: FormEvent) {
    e.preventDefault();
    const pw = passwordModal.password;
    const confirm = passwordModal.confirm;
    if (pw.length < 8) {
      setPasswordModal((prev) => ({ ...prev, err: "Password must be at least 8 characters." }));
      return;
    }
    if (pw !== confirm) {
      setPasswordModal((prev) => ({ ...prev, err: "Password confirmation does not match." }));
      return;
    }
    setErr(null);
    setMsg(null);
    setPasswordModal((prev) => ({ ...prev, busy: true, err: null }));
    try {
      await apiPatch(`/api/admin/users/${passwordModal.userId}`, { password: pw });
      setMsg(`Password updated for ${passwordModal.email}.`);
      void mutate();
      setPasswordModal({
        open: false,
        userId: "",
        email: "",
        password: "",
        confirm: "",
        reveal: false,
        err: null,
        busy: false,
      });
    } catch (ex) {
      setPasswordModal((prev) => ({ ...prev, err: ex instanceof Error ? ex.message : "Password update failed", busy: false }));
    }
  }

  return (
    <div className="admin-panels">
      <section className="admin-panel">
        <div className="admin-panel-hd">
          <span className="panel-kicker">Provision</span>
          <h2>Create premium login</h2>
          <p className="admin-workspace-sub" style={{ marginTop: 6 }}>
            Creates a <strong>premium</strong> user with a controlled duration. Share credentials through a secure channel; passwords are
            not shown again.
          </p>
        </div>
        <form className="admin-form-grid" onSubmit={(e) => void onCreate(e)}>
          <label className="field field--wide">
            <span className="field-lbl">Username</span>
            <input
              type="text"
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. admin"
              required
            />
          </label>
          <label className="field field--wide">
            <span className="field-lbl">Email</span>
            <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label className="field field--wide">
            <span className="field-lbl">First name</span>
            <input type="text" autoComplete="off" value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
          </label>
          <label className="field field--wide">
            <span className="field-lbl">Last name</span>
            <input type="text" autoComplete="off" value={lastName} onChange={(e) => setLastName(e.target.value)} required />
          </label>
          <label className="field field--wide">
            <span className="field-lbl">Organization (optional)</span>
            <input type="text" autoComplete="off" value={organization} onChange={(e) => setOrganization(e.target.value)} />
          </label>
          <label className="field field--wide">
            <span className="field-lbl">Initial password</span>
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
          </label>
          <label className="field field--wide" style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <input type="checkbox" checked={grantAdmin} onChange={(e) => setGrantAdmin(e.target.checked)} />
            <span className="field-lbl" style={{ margin: 0 }}>
              Grant full Setup access (app administrator)
            </span>
          </label>
          <label className="field field--wide">
            <span className="field-lbl">Premium period</span>
            <select
              className="the-input"
              value={String(createPremiumDays)}
              onChange={(e) => setCreatePremiumDays(Number.parseInt(e.target.value, 10) || 30)}
            >
              {PREMIUM_DURATIONS.map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>
          {err ? <p className="field-error field--wide">{err}</p> : null}
          {msg ? <p className="connector-type-hint field--wide">{msg}</p> : null}
          <div className="field field--wide field--actions">
            <button type="submit" className="btn-primary btn-admin" disabled={busy}>
              {busy ? "Creating…" : "Create premium user"}
            </button>
          </div>
        </form>
      </section>

      <section className="admin-panel admin-panel--list">
        <div className="admin-panel-hd">
          <span className="panel-kicker">Directory</span>
          <h2>Accounts</h2>
          <p className="admin-workspace-sub" style={{ marginTop: 6 }}>
            Reset password, change tier or admin flag, deactivate (blocks sign-in), or delete. You cannot remove the last active administrator.
          </p>
        </div>
        {isLoading && <p className="rp-muted">Loading…</p>}
        {error ? <p className="field-error">Could not load users.</p> : null}
        {!isLoading && !error && (
          <div className="provider-list admin-sublist">
            {(data || []).map((u) => (
              <article key={u.id} className="provider-row provider-row--user">
                <div className="user-card-main">
                  <div className="user-card-summary">
                    <div className="provider-name">{`${u.first_name || ""} ${u.last_name || ""}`.trim() || u.username}</div>
                    <div className="provider-meta">{u.username}</div>
                    <div className="provider-meta">{u.email}</div>
                    {u.organization ? <div className="provider-meta">{u.organization}</div> : null}
                    <div className="provider-meta provider-meta--chips">
                      <span className="meta-chip">{u.is_admin ? "Admin" : "User"}</span>
                      <span className="meta-chip">{u.subscription_tier}</span>
                      <span className={`meta-chip ${u.is_active ? "meta-chip--ok" : "meta-chip--danger"}`}>
                        {u.is_active ? "Active" : "Inactive"}
                      </span>
                      {u.is_reserved_admin ? (
                        <span className="meta-chip meta-chip--ok">Premium access never expires</span>
                      ) : null}
                      {u.subscription_tier === "premium" && u.premium_expires_at && !u.is_reserved_admin ? (
                        <span className={`meta-chip ${u.premium_active ? "meta-chip--ok" : "meta-chip--danger"}`}>
                          Premium until {new Date(u.premium_expires_at).toLocaleDateString()}
                        </span>
                      ) : null}
                      {u.created_at ? <span className="meta-chip">Joined {new Date(u.created_at).toLocaleDateString()}</span> : null}
                    </div>
                  </div>
                  <div className="user-card-controls">
                    <div className="user-controls-settings">
                      <label className="user-control-field">
                        <span className="user-control-label">Subscription tier</span>
                        <select
                          className="the-input"
                          value={u.subscription_tier}
                          disabled={rowBusy === u.id || u.is_reserved_admin}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === u.subscription_tier) return;
                            const duration = rowPremiumDays[u.id] || 30;
                            if (v === "premium") {
                              void patchUser(
                                u.id,
                                { subscription_tier: "premium", premium_days: duration },
                                `Tier for ${u.email} set to premium (${duration} days).`,
                              );
                            } else {
                              void patchUser(u.id, { subscription_tier: "free" }, `Tier for ${u.email} set to free.`);
                            }
                          }}
                        >
                          {TIERS.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="user-control-field">
                        <span className="user-control-label">Premium duration</span>
                        {u.is_reserved_admin ? (
                          <div className="rp-muted">Not applicable for reserved admin</div>
                        ) : (
                          <select
                            className="the-input"
                            value={String(rowPremiumDays[u.id] || 30)}
                            disabled={rowBusy === u.id}
                            onChange={(e) =>
                              setRowPremiumDays((prev) => ({ ...prev, [u.id]: Number.parseInt(e.target.value, 10) || 30 }))
                            }
                          >
                            {PREMIUM_DURATIONS.map((d) => (
                              <option key={d} value={d}>
                                {d} days
                              </option>
                            ))}
                          </select>
                        )}
                      </label>
                    </div>

                    <div className="user-controls-access">
                      <label className="user-admin-inline user-admin-inline--check">
                        <input
                          type="checkbox"
                          checked={u.is_admin}
                          disabled={rowBusy === u.id || u.is_reserved_admin}
                          onChange={(e) => void patchUser(u.id, { is_admin: e.target.checked }, `Admin flag updated for ${u.email}.`)}
                        />
                        <span className="rp-muted">Admin access</span>
                      </label>
                    </div>

                    <div className="user-controls-actions">
                      <button
                        type="button"
                        className="btn-secondary btn-admin"
                        disabled={rowBusy === u.id}
                        onClick={() => openProfileModal(u)}
                      >
                        Edit profile
                      </button>
                      {!u.is_reserved_admin ? (
                        <button
                          type="button"
                          className="btn-primary btn-admin"
                          disabled={rowBusy === u.id}
                          onClick={() => {
                            const duration = rowPremiumDays[u.id] || 30;
                            void patchUser(
                              u.id,
                              { premium_days: duration },
                              `Renewed premium for ${u.email} by ${duration} days.`,
                            );
                          }}
                        >
                          Renew premium
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn-secondary btn-admin"
                        disabled={rowBusy === u.id}
                        onClick={() => openPasswordModal(u.id, u.email)}
                      >
                        Set password
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-admin"
                        disabled={rowBusy === u.id}
                        onClick={() =>
                          void patchUser(
                            u.id,
                            { is_active: !u.is_active },
                            u.is_active ? `${u.email} deactivated.` : `${u.email} reactivated.`,
                          )
                        }
                      >
                        {u.is_active ? "Deactivate" : "Reactivate"}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-admin btn-admin-danger"
                        disabled={rowBusy === u.id}
                        onClick={() => void deleteUser(u.id, u.email)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            ))}
            {data && data.length === 0 && <p className="rp-muted">No accounts yet.</p>}
          </div>
        )}
      </section>
      {profileModal.open ? (
        <div className="modal-overlay" role="presentation" onClick={closeProfileModal}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="Edit user profile" onClick={(e) => e.stopPropagation()}>
            <h3>Edit profile</h3>
            <p style={{ marginBottom: 12 }}>Update account identity fields used across admin and access workflows.</p>
            <form className="admin-form-grid" onSubmit={(e) => void submitProfileUpdate(e)}>
              <label className="field field--wide">
                <span className="field-lbl">Email</span>
                <input
                  type="email"
                  value={profileModal.email}
                  onChange={(e) => setProfileModal((prev) => ({ ...prev, email: e.target.value }))}
                  required
                />
              </label>
              <label className="field field--wide">
                <span className="field-lbl">Username</span>
                <input
                  type="text"
                  value={profileModal.username}
                  onChange={(e) => setProfileModal((prev) => ({ ...prev, username: e.target.value }))}
                  required
                />
              </label>
              <label className="field field--wide">
                <span className="field-lbl">First name</span>
                <input
                  type="text"
                  value={profileModal.firstName}
                  onChange={(e) => setProfileModal((prev) => ({ ...prev, firstName: e.target.value }))}
                  required
                />
              </label>
              <label className="field field--wide">
                <span className="field-lbl">Last name</span>
                <input
                  type="text"
                  value={profileModal.lastName}
                  onChange={(e) => setProfileModal((prev) => ({ ...prev, lastName: e.target.value }))}
                  required
                />
              </label>
              <label className="field field--wide">
                <span className="field-lbl">Organization (optional)</span>
                <input
                  type="text"
                  value={profileModal.organization}
                  onChange={(e) => setProfileModal((prev) => ({ ...prev, organization: e.target.value }))}
                />
              </label>
              {profileModal.err ? <p className="field-error field--wide">{profileModal.err}</p> : null}
              <div className="modal-actions field--wide">
                <button type="button" className="btn-secondary btn-admin" onClick={closeProfileModal} disabled={profileModal.busy}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary btn-admin" disabled={profileModal.busy}>
                  {profileModal.busy ? "Saving…" : "Save profile"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
      {passwordModal.open ? (
        <div className="modal-overlay" role="presentation" onClick={closePasswordModal}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="Set user password" onClick={(e) => e.stopPropagation()}>
            <h3>Set password</h3>
            <p style={{ marginBottom: 12 }}>
              Update password for <strong>{passwordModal.email}</strong>. The password is hidden and never shown in logs.
            </p>
            <form className="admin-form-grid" onSubmit={(e) => void submitPasswordReset(e)}>
              <label className="field field--wide">
                <span className="field-lbl">New password</span>
                <input
                  type={passwordModal.reveal ? "text" : "password"}
                  autoComplete="new-password"
                  value={passwordModal.password}
                  onChange={(e) => setPasswordModal((prev) => ({ ...prev, password: e.target.value }))}
                  minLength={8}
                  required
                />
              </label>
              <label className="field field--wide">
                <span className="field-lbl">Confirm password</span>
                <input
                  type={passwordModal.reveal ? "text" : "password"}
                  autoComplete="new-password"
                  value={passwordModal.confirm}
                  onChange={(e) => setPasswordModal((prev) => ({ ...prev, confirm: e.target.value }))}
                  minLength={8}
                  required
                />
              </label>
              <label className="user-admin-inline user-admin-inline--check field--wide">
                <input
                  type="checkbox"
                  checked={passwordModal.reveal}
                  onChange={(e) => setPasswordModal((prev) => ({ ...prev, reveal: e.target.checked }))}
                />
                <span className="rp-muted">Show password text</span>
              </label>
              {passwordModal.err ? <p className="field-error field--wide">{passwordModal.err}</p> : null}
              <div className="modal-actions field--wide">
                <button type="button" className="btn-secondary btn-admin" onClick={closePasswordModal} disabled={passwordModal.busy}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary btn-admin" disabled={passwordModal.busy}>
                  {passwordModal.busy ? "Saving…" : "Save password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
