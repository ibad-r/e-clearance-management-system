import React, { useCallback, useEffect, useMemo, useState } from "react";

const API_BASE = "/api/v1/demo-panel";

function statusBadgeClass(status) {
  if (status === "CLEARED" || status === "COMPLETED") return "badge badge-ok";
  if (status === "ACTION_REQUIRED") return "badge badge-bad";
  if (status === "IN_PROGRESS" || status === "CHECKING") return "badge badge-primary";
  return "badge badge-wait";
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

export default function App() {
  const [tab, setTab] = useState("employee");
  const [employeeCases, setEmployeeCases] = useState([]);
  const [studentRequests, setStudentRequests] = useState([]);
  const [selectedEmpId, setSelectedEmpId] = useState(null);
  const [selectedStuId, setSelectedStuId] = useState(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((text, tone = "ok") => {
    setToast({ text, tone });
    window.clearTimeout(window.__demoToastTimer);
    window.__demoToastTimer = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [empRes, stuRes] = await Promise.all([
        fetch(`${API_BASE}/employee/cases`),
        fetch(`${API_BASE}/student/requests`),
      ]);
      const empJson = await empRes.json();
      const stuJson = await stuRes.json();
      if (!empRes.ok) throw new Error(empJson?.error?.message || "Failed to load Employee cases.");
      if (!stuRes.ok) throw new Error(stuJson?.error?.message || "Failed to load Student requests.");

      const emps = empJson.data || [];
      const stus = stuJson.data || [];
      setEmployeeCases(emps);
      setStudentRequests(stus);

      setSelectedEmpId((prev) =>
        emps.some((c) => c.caseId === prev) ? prev : emps[0]?.caseId ?? null,
      );
      setSelectedStuId((prev) =>
        stus.some((r) => r.requestId === prev) ? prev : stus[0]?.requestId ?? null,
      );
    } catch (err) {
      showToast(err.message || "Could not load clearance cases.", "bad");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return employeeCases;
    return employeeCases.filter(
      (c) =>
        c.employeeName.toLowerCase().includes(q) ||
        c.employeeEmail.toLowerCase().includes(q) ||
        c.caseId.toLowerCase().includes(q),
    );
  }, [employeeCases, search]);

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return studentRequests;
    return studentRequests.filter(
      (r) =>
        r.studentName.toLowerCase().includes(q) ||
        r.sapId.toLowerCase().includes(q) ||
        r.referenceNumber.toLowerCase().includes(q),
    );
  }, [studentRequests, search]);

  const selectedEmp =
    employeeCases.find((c) => c.caseId === selectedEmpId) ?? filteredEmployees[0] ?? null;
  const selectedStu =
    studentRequests.find((r) => r.requestId === selectedStuId) ?? filteredStudents[0] ?? null;

  async function updateEmployeeRecord(caseId, stepOrder, count, deptName) {
    const key = `emp:${caseId}:${stepOrder}:${count}`;
    setBusyKey(key);
    try {
      const res = await fetch(`${API_BASE}/employee/cases/${caseId}/departments/${stepOrder}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || "Update failed.");
      showToast(
        count === 0
          ? `${deptName} marked CLEARED in PostgreSQL (DB = 0). Now tap "Recheck Clearance" in the Mobile App.`
          : `${deptName} set to PENDING ISSUE in PostgreSQL (DB = ${count}).`,
        "ok",
      );
      await loadAll();
    } catch (err) {
      showToast(err.message || "Failed to update employee department record.", "bad");
    } finally {
      setBusyKey(null);
    }
  }

  async function runStudentAction(sapId, operation, label) {
    const key = `stu:${sapId}:${operation}`;
    setBusyKey(key);
    try {
      const res = await fetch(`${API_BASE}/student/requests/${encodeURIComponent(sapId)}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || "Student action failed.");
      showToast(
        `${label} updated in PostgreSQL. Now tap "Recheck Clearance" in the Mobile App.`,
        "ok",
      );
      await loadAll();
    } catch (err) {
      showToast(err.message || "Failed to update student department record.", "bad");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div>
      <div className="demo-strip">
        <span>
          LOCAL DEMO SIMULATOR · External University Department Records (Dev/Demo Only) · Connected
          to PostgreSQL
        </span>
        <span>http://localhost:4000/demo-panel</span>
      </div>

      <header className="header">
        <div className="brand">
          <div className="logo">EC</div>
          <div>
            <h1>Department Records Portal</h1>
            <p>Riphah International University · E-Clearance Verification Simulator</p>
          </div>
        </div>

        <div className="header-actions">
          <div className="tabs">
            <button
              type="button"
              className={`tab-btn ${tab === "employee" ? "active" : ""}`}
              onClick={() => {
                setTab("employee");
                setSearch("");
              }}
            >
              Employee Records (14 Areas)
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "student" ? "active" : ""}`}
              onClick={() => {
                setTab("student");
                setSearch("");
              }}
            >
              Student Records (5 Areas)
            </button>
          </div>

          <button
            type="button"
            className="btn btn-outline"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            {loading ? "Refreshing…" : "↻ Refresh Cases"}
          </button>
        </div>
      </header>

      {tab === "employee" ? (
        <main className="workspace">
          <aside className="card">
            <div className="sidebar-head">
              <h2>Active Employee Cases</h2>
              <span className="badge badge-primary">{filteredEmployees.length} Cases</span>
            </div>

            <input
              className="search-input"
              placeholder="Search employee name, email, or case ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <div className="case-list">
              {filteredEmployees.length === 0 ? (
                <div className="empty-state">
                  No Employee clearance cases found yet. Start one in the Mobile App, then click
                  Refresh Cases.
                </div>
              ) : (
                filteredEmployees.map((c) => (
                  <button
                    key={c.caseId}
                    type="button"
                    className={`case-item ${selectedEmp?.caseId === c.caseId ? "selected" : ""}`}
                    onClick={() => setSelectedEmpId(c.caseId)}
                  >
                    <div className="case-item-top">
                      <span className="case-name">{c.employeeName}</span>
                    </div>
                    <div className="case-item-top">
                      <span className="case-meta">{c.employeeEmail}</span>
                      <span className={statusBadgeClass(c.status)}>{c.status}</span>
                    </div>
                    <span
                      className="case-sub"
                      style={{ color: c.status === "COMPLETED" ? "var(--ok)" : "var(--ink)" }}
                    >
                      {c.blockingStage
                        ? `Paused at Step ${c.blockingStage.stepOrder} · ${c.blockingStage.departmentName}`
                        : "All 14 areas cleared"}{" "}
                      · {c.clearedCount} / {c.totalStages} cleared
                    </span>
                  </button>
                ))
              )}
            </div>
          </aside>

          <section className="detail-col">
            {!selectedEmp ? (
              <div className="card empty-state">
                Select an Employee clearance case on the left to inspect and update its 14
                department records.
              </div>
            ) : (
              <>
                {selectedEmp.blockingStage ? (
                  <div className="blocking-card">
                    <div className="case-item-top">
                      <div>
                        <div className="blocking-kicker">
                          CURRENT BLOCKING DEPARTMENT · STEP {selectedEmp.blockingStage.stepOrder}{" "}
                          OF {selectedEmp.totalStages}
                        </div>
                        <h2 className="blocking-title">
                          {selectedEmp.blockingStage.departmentName}
                        </h2>
                      </div>
                      <span className="badge badge-bad">ACTION_REQUIRED</span>
                    </div>

                    <div className="issue-box">
                      <p>
                        {selectedEmp.blockingStage.note ||
                          "Pending department clearance requirement."}
                      </p>
                      <small>
                        PostgreSQL Record: department_demo_records · Outstanding Count ={" "}
                        {selectedEmp.blockingStage.dbOutstandingCount ?? "N/A"} · Employee:{" "}
                        {selectedEmp.employeeEmail}
                      </small>
                    </div>

                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn btn-ok"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void updateEmployeeRecord(
                            selectedEmp.caseId,
                            selectedEmp.blockingStage.stepOrder,
                            0,
                            selectedEmp.blockingStage.departmentName,
                          )
                        }
                      >
                        ✓ Mark {selectedEmp.blockingStage.departmentName} Cleared (Set DB = 0)
                      </button>

                      <button
                        type="button"
                        className="btn btn-bad-outline"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void updateEmployeeRecord(
                            selectedEmp.caseId,
                            selectedEmp.blockingStage.stepOrder,
                            1,
                            selectedEmp.blockingStage.departmentName,
                          )
                        }
                      >
                        ! Keep / Set Pending Issue (Set DB = 1)
                      </button>
                    </div>

                    <div className="hint-box">
                      <strong>Live Demo Flow:</strong> Click{" "}
                      <strong>Mark Cleared (Set DB = 0)</strong> above, then switch to the Mobile
                      App and tap <strong>Recheck Clearance</strong> — the backend will re-verify
                      PostgreSQL and automatically advance to the next department.
                    </div>
                  </div>
                ) : (
                  <div className="card">
                    <div className="case-item-top">
                      <div>
                        <h2 style={{ margin: 0, fontSize: 18 }}>{selectedEmp.employeeName}</h2>
                        <p className="case-meta" style={{ margin: "4px 0 0" }}>
                          {selectedEmp.employeeEmail} · {selectedEmp.employeeNumber}
                        </p>
                      </div>
                      <span className={statusBadgeClass(selectedEmp.status)}>
                        {selectedEmp.status}
                      </span>
                    </div>
                  </div>
                )}

                <div className="card">
                  <div className="table-head">
                    <h3>14 Clearance Areas · Riphah/HR/XX/PM/F-003</h3>
                    <span className="mono">Case: {selectedEmp.caseId}</span>
                  </div>

                  <div className="area-list">
                    {selectedEmp.stages.map((st) => {
                      const isBlocking = st.status === "ACTION_REQUIRED";
                      const hasRecord = st.dbOutstandingCount !== null;
                      return (
                        <div key={st.stepOrder} className={`area-row ${isBlocking ? "blocking" : ""}`}>
                          <div className="area-left">
                            <span className="step-pill">{pad2(st.stepOrder)}</span>
                            <strong style={{ fontSize: 13.5 }}>{st.departmentName}</strong>
                          </div>

                          <div className="area-right">
                            <span className="case-meta">
                              DB:{" "}
                              {hasRecord
                                ? st.dbOutstandingCount === 0
                                  ? "0 (Nil)"
                                  : `${st.dbOutstandingCount} (Outstanding)`
                                : "No Record (N/A)"}
                            </span>
                            <span className={statusBadgeClass(st.status)}>{st.status}</span>
                            {hasRecord && selectedEmp.status !== "COMPLETED" && (
                              <button
                                type="button"
                                className={`btn btn-sm ${
                                  st.dbOutstandingCount > 0 ? "btn-ok" : "btn-outline"
                                }`}
                                disabled={busyKey !== null}
                                onClick={() =>
                                  void updateEmployeeRecord(
                                    selectedEmp.caseId,
                                    st.stepOrder,
                                    st.dbOutstandingCount > 0 ? 0 : 1,
                                    st.departmentName,
                                  )
                                }
                              >
                                {st.dbOutstandingCount > 0 ? "Mark Cleared" : "Flag Issue"}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </section>
        </main>
      ) : (
        <main className="workspace">
          <aside className="card">
            <div className="sidebar-head">
              <h2>Active Student Requests</h2>
              <span className="badge badge-primary">{filteredStudents.length} Requests</span>
            </div>

            <input
              className="search-input"
              placeholder="Search student name, SAP ID, or reference…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <div className="case-list">
              {filteredStudents.length === 0 ? (
                <div className="empty-state">
                  No Student clearance requests found yet. Start one in the Mobile App, then click
                  Refresh Cases.
                </div>
              ) : (
                filteredStudents.map((r) => (
                  <button
                    key={r.requestId}
                    type="button"
                    className={`case-item ${selectedStu?.requestId === r.requestId ? "selected" : ""}`}
                    onClick={() => setSelectedStuId(r.requestId)}
                  >
                    <div className="case-item-top">
                      <span className="case-name">{r.studentName}</span>
                      <span className={statusBadgeClass(r.blockingDepartment ? "ACTION_REQUIRED" : r.status)}>
                        {r.blockingDepartment ? "ACTION_REQUIRED" : r.status}
                      </span>
                    </div>
                    <span className="case-meta">
                      SAP {r.sapId} · {r.program}
                    </span>
                    <span
                      className="case-sub"
                      style={{ color: r.status === "COMPLETED" ? "var(--ok)" : "var(--ink)" }}
                    >
                      {r.blockingDepartment
                        ? `Paused at ${r.blockingDepartment.departmentName}`
                        : `All ${r.totalDepartments} departments cleared`}
                    </span>
                  </button>
                ))
              )}
            </div>
          </aside>

          <section className="detail-col">
            {!selectedStu ? (
              <div className="card empty-state">
                Select a Student clearance request on the left to inspect and update its 5
                department records.
              </div>
            ) : (
              <>
                <div className="card">
                  <div className="case-item-top">
                    <div>
                      <h2 style={{ margin: 0, fontSize: 18 }}>
                        {selectedStu.studentName} · SAP ID: {selectedStu.sapId}
                      </h2>
                      <p className="case-meta" style={{ margin: "4px 0 0" }}>
                        RIPHAH/SSD/OFD/Clearance form/2022 · {selectedStu.referenceNumber} ·{" "}
                        {selectedStu.clearedCount} of {selectedStu.totalDepartments} Cleared
                      </p>
                    </div>
                    <span className={statusBadgeClass(selectedStu.status)}>
                      {selectedStu.status}
                    </span>
                  </div>
                </div>

                {selectedStu.departments.map((d) => {
                  const isBlocking = d.status === "ACTION_REQUIRED";
                  const actions = getStudentActions(d);
                  return (
                    <div
                      key={d.departmentCode}
                      className={`stu-dept-card ${isBlocking ? "blocking" : ""}`}
                    >
                      <div className="stu-dept-info">
                        <div className="stu-dept-top">
                          <span className="step-pill">{pad2(d.stepOrder)}</span>
                          <strong>{d.departmentName}</strong>
                          <span className={statusBadgeClass(d.status)}>{d.status}</span>
                          <span className="case-meta">
                            DB: {d.dbPending ? "Pending Issue" : "Clear (Nil)"}
                          </span>
                        </div>
                        <p className="stu-dept-desc">
                          {d.remarks ||
                            (d.status === "CLEARED"
                              ? `Cleared by ${d.departmentName}.`
                              : d.status === "NOT_REQUIRED"
                                ? "Not required for your program."
                                : "Waiting for previous department.")}
                        </p>
                      </div>

                      <div className="btn-row">
                        {actions.map((act) => (
                          <button
                            key={act.op}
                            type="button"
                            className={`btn btn-sm ${act.primary ? "btn-ok" : "btn-outline"}`}
                            disabled={busyKey !== null}
                            onClick={() => void runStudentAction(selectedStu.sapId, act.op, act.label)}
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}

                <div className="hint-box">
                  <strong>Live Demo Flow:</strong> Update the blocking department record above, then
                  tap <strong>Recheck Clearance</strong> in the Student Mobile App to verify live
                  against PostgreSQL.
                </div>
              </>
            )}
          </section>
        </main>
      )}

      {toast && <div className={`toast ${toast.tone}`}>{toast.text}</div>}
    </div>
  );
}

function getStudentActions(dept) {
  switch (dept.departmentCode) {
    case "LIBRARY": {
      const actions = [];
      if (dept.dbDetails?.pendingReturn) {
        actions.push({ op: "return-book", label: "✓ Mark Book Returned", primary: true });
      }
      if ((dept.dbDetails?.unpaidFineAmount ?? 0) > 0) {
        actions.push({ op: "pay-fine", label: "✓ Mark Fine Paid", primary: true });
      }
      if (actions.length === 0) {
        actions.push({ op: "flag-book", label: "Flag Overdue Book", primary: false });
      }
      return actions;
    }
    case "FEE_DUES":
      return dept.dbPending
        ? [{ op: "pay-fee", label: "✓ Mark Fee Challan Paid", primary: true }]
        : [{ op: "flag-fee", label: "Flag Pending Dues", primary: false }];
    case "STUDENT_SERVICE":
      return dept.dbPending
        ? [{ op: "resolve-hold", label: "✓ Resolve Open Hold", primary: true }]
        : [{ op: "flag-hold", label: "Flag Open Hold", primary: false }];
    case "LABORATORY":
      if (dept.applicability === "NOT_REQUIRED" || dept.dbDetails?.required === false) {
        return [];
      }
      return dept.dbPending
        ? [{ op: "return-lab-item", label: "✓ Mark Lab Kit Returned", primary: true }]
        : [{ op: "flag-lab", label: "Flag Lab Item", primary: false }];
    case "COORDINATION_OFFICE":
      return dept.dbPending
        ? [{ op: "submit-document", label: "✓ Mark Documents Submitted", primary: true }]
        : [{ op: "flag-document", label: "Flag Missing Document", primary: false }];
    default:
      return [];
  }
}
