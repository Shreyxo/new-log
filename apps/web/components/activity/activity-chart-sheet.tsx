"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Field,
  PaperBody,
  PaperPage,
  PaperRow,
  PaperTable,
  PaperTd,
  PaperTh,
  TickBox,
} from "@/components/paper";
import { SheetViewer, type CompletionDot } from "@/components/viewer/sheet-viewer";
import { SaveBadge, type SaveStatus } from "@/components/student/save-badge";
import { ACTIVITY_MONTH_LABELS } from "@/lib/constants";
import { signedBy } from "@/lib/format";
import {
  confirmEntryAction,
  updateEntryDateAction,
  verifyEntryAction,
} from "@/lib/actions/activity-chart";
import { registerActivityDateFlusher } from "@/lib/activity-date-flush";
import type { ChartEntry } from "@/lib/services/activity-chart";

export type ActivityChartMode = "student" | "guide" | "hod";

export type ActivityChartScreenProps = {
  groupId: string;
  groupNo: string | null;
  guideName: string | null;
  month: keyof typeof ACTIVITY_MONTH_LABELS;
  entries: ChartEntry[];
  mode: ActivityChartMode;
  /** False until the group is ACTIVE (or once the PDF is generated). */
  editable: boolean;
  print: boolean;
  /** Where the toolbar "Print / PDF" button points (?print=1). */
  printHref: string;
};

function ActionButton({
  children,
  onClick,
  disabled = false,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="print-hide"
      style={{
        border: "1px solid #000",
        background: "#fff",
        color: "#000",
        padding: "1px 10px",
        fontSize: "11px",
        fontFamily: "Arial, Helvetica, sans-serif",
        cursor: disabled ? "wait" : "pointer",
        opacity: disabled ? 0.6 : 1,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </button>
  );
}

function entryDot(entry: ChartEntry): CompletionDot {
  if (entry.status === "GUIDE_VERIFIED") return "full";
  if (entry.status === "STUDENT_CONFIRMED") return "half";
  return "empty";
}

/**
 * One month of the Activity Chart (SPEC.md B7). Columns Date, Activity Planned,
 * Complete/Incomplete, student sign, guide sign. The student confirms a row,
 * the assigned guide verifies it; editing a verified row resets it and needs a
 * fresh countersign. Same markup on screen and in print.
 */
export function ActivityChartScreen({
  groupId: _groupId,
  groupNo,
  guideName,
  month,
  entries,
  mode,
  editable,
  print,
  printHref,
}: ActivityChartScreenProps) {
  void _groupId;
  const [rows, setRows] = useState<ChartEntry[]>(entries);
  const [dates, setDates] = useState<Record<string, string>>(() =>
    Object.fromEntries(entries.map((entry) => [entry.id, entry.date])),
  );
  const [marks, setMarks] = useState<Record<string, "COMPLETE" | "INCOMPLETE" | null>>(() =>
    Object.fromEntries(entries.map((entry) => [entry.id, entry.statusText])),
  );
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [busyRows, setBusyRows] = useState<Record<string, boolean>>({});

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const datesRef = useRef(dates);
  datesRef.current = dates;
  const dateTimersRef = useRef<Record<string, ReturnType<typeof setTimeout> | undefined>>({});
  const dateInFlightRef = useRef<Record<string, Promise<void> | undefined>>({});

  useEffect(() => {
    setRows(entries);
    const nextDates = Object.fromEntries(entries.map((entry) => [entry.id, entry.date]));
    setDates(nextDates);
    datesRef.current = nextDates;
    setMarks(Object.fromEntries(entries.map((entry) => [entry.id, entry.statusText])));
  }, [entries, month]);

  const verified = rows.filter((row) => row.status === "GUIDE_VERIFIED").length;

  function setRowBusy(id: string, busy: boolean) {
    setBusyRows((prev) => {
      if (busy) return { ...prev, [id]: true };
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function patchRow(id: string, next: Partial<ChartEntry>) {
    setRows((prev) => {
      const updated = prev.map((row) => (row.id === id ? { ...row, ...next } : row));
      rowsRef.current = updated;
      return updated;
    });
  }

  const persistRowDate = useCallback(async (entryId: string, rawValue: string) => {
    const trimmed = rawValue.trim();
    const currentRow = rowsRef.current.find((row) => row.id === entryId);
    if (!currentRow || currentRow.date === trimmed) return;

    // Wait for any earlier date write on this row before checking/saving again.
    const previous = dateInFlightRef.current[entryId];
    if (previous) {
      await previous.catch(() => undefined);
    }
    const latestRow = rowsRef.current.find((row) => row.id === entryId);
    const latestValue = (datesRef.current[entryId] ?? rawValue).trim();
    if (!latestRow || latestRow.date === latestValue) return;

    const task = (async () => {
      setStatus("saving");
      setMessage(null);
      const result = await updateEntryDateAction({ entryId, date: latestValue });
      if (result.success) {
        patchRow(entryId, {
          date: result.data.date,
          status: result.data.status,
          ...(result.data.guideCleared ? { guideSign: null } : {}),
        });
        setDates((prev) => {
          if ((prev[entryId] ?? "").trim() !== latestValue) return prev;
          const next = { ...prev, [entryId]: result.data.date };
          datesRef.current = next;
          return next;
        });
        setStatus("saved");
      } else {
        setStatus("error");
        setMessage(result.error);
      }
    })();

    dateInFlightRef.current[entryId] = task;
    try {
      await task;
    } finally {
      if (dateInFlightRef.current[entryId] === task) {
        delete dateInFlightRef.current[entryId];
      }
    }
  }, []);

  useEffect(() => {
    if (mode !== "student" || !editable || print) return;
    return registerActivityDateFlusher(async () => {
      for (const id of Object.keys(dateTimersRef.current)) {
        clearTimeout(dateTimersRef.current[id]);
        delete dateTimersRef.current[id];
      }
      const pendingSaves = rowsRef.current
        .filter((row) => (datesRef.current[row.id] ?? "").trim() !== row.date)
        .map((row) => persistRowDate(row.id, datesRef.current[row.id] ?? ""));
      const inFlight = Object.values(dateInFlightRef.current).filter(
        (promise): promise is Promise<void> => Boolean(promise),
      );
      await Promise.all([...pendingSaves, ...inFlight]);
    });
  }, [editable, mode, persistRowDate, print]);

  useEffect(() => {
    const timers = dateTimersRef.current;
    return () => {
      for (const id of Object.keys(timers)) {
        clearTimeout(timers[id]);
      }
    };
  }, []);

  function handleDateChange(entryId: string, value: string) {
    setDates((prev) => {
      const next = { ...prev, [entryId]: value };
      datesRef.current = next;
      return next;
    });
    if (dateTimersRef.current[entryId]) {
      clearTimeout(dateTimersRef.current[entryId]);
    }
    dateTimersRef.current[entryId] = setTimeout(() => {
      delete dateTimersRef.current[entryId];
      void persistRowDate(entryId, value);
    }, 450);
  }

  function flushRowDate(entryId: string) {
    if (dateTimersRef.current[entryId]) {
      clearTimeout(dateTimersRef.current[entryId]);
      delete dateTimersRef.current[entryId];
    }
    void persistRowDate(entryId, datesRef.current[entryId] ?? "");
  }

  async function confirm(row: ChartEntry) {
    if (busyRows[row.id]) return;
    const mark = marks[row.id] ?? null;
    if (!mark) {
      setStatus("error");
      setMessage("Choose Complete or Incomplete before confirming.");
      return;
    }
    if (dateTimersRef.current[row.id]) {
      clearTimeout(dateTimersRef.current[row.id]);
      delete dateTimersRef.current[row.id];
    }
    const inFlight = dateInFlightRef.current[row.id];
    if (inFlight) {
      await inFlight.catch(() => undefined);
    }
    setRowBusy(row.id, true);
    setStatus("saving");
    setMessage(null);
    try {
      const nextDate = datesRef.current[row.id] ?? dates[row.id] ?? "";
      const result = await confirmEntryAction({
        entryId: row.id,
        date: nextDate,
        statusText: mark,
      });
      if (result.success) {
        setDates((prev) => {
          const next = { ...prev, [row.id]: result.data.date };
          datesRef.current = next;
          return next;
        });
        patchRow(row.id, {
          status: result.data.status,
          statusText: mark,
          date: result.data.date,
          studentSign: { name: result.data.studentName ?? guideName, at: result.data.studentConfirmedAt },
          // Confirming always resets the row to STUDENT_CONFIRMED (master rule 7),
          // so any previous guide countersign is cleared until verified again.
          guideSign: null,
        });
        setStatus("saved");
      } else {
        setStatus("error");
        setMessage(result.error);
      }
    } finally {
      setRowBusy(row.id, false);
    }
  }

  async function verify(row: ChartEntry) {
    if (busyRows[row.id]) return;
    setRowBusy(row.id, true);
    setStatus("saving");
    setMessage(null);
    try {
      const result = await verifyEntryAction({ entryId: row.id });
      if (result.success) {
        patchRow(row.id, {
          status: result.data.status,
          guideSign: { name: result.data.guideName ?? guideName, at: result.data.guideVerifiedAt },
        });
        setStatus("saved");
      } else {
        setStatus("error");
        setMessage(result.error);
      }
    } finally {
      setRowBusy(row.id, false);
    }
  }

  function renderSheet(): ReactNode {
    return (
      <PaperPage>
        <div className="paper-title">Activity Chart</div>
        <div className="paper-subtitle">{ACTIVITY_MONTH_LABELS[month]}</div>

        <PaperTable style={{ marginTop: "10px" }}>
          <PaperBody>
            <PaperRow>
              <PaperTh width="7%">Sr. No</PaperTh>
              <PaperTh width="13%">Date</PaperTh>
              <PaperTh width="34%">Activity Planned</PaperTh>
              <PaperTh width="14%">Complete / Incomplete</PaperTh>
              <PaperTh width="16%">Signature of student</PaperTh>
              <PaperTh width="16%">Signature of guide</PaperTh>
            </PaperRow>
            {rows.map((row) => {
              const dateEditable = mode === "student" && editable;
              const markEditable = mode === "student" && editable;
              const canConfirm = mode === "student" && editable;
              const canVerify =
                mode === "guide" && editable && row.status === "STUDENT_CONFIRMED";
              const mark = marks[row.id] ?? null;
              const isBusy = Boolean(busyRows[row.id]);
              const isDirty =
                (dates[row.id] ?? "").trim() !== row.date || mark !== row.statusText;
              return (
                <PaperRow key={row.id}>
                  <PaperTd style={{ textAlign: "center" }}>{row.sortOrder}</PaperTd>
                  <PaperTd>
                    <Field
                      value={dates[row.id] ?? ""}
                      onValueChange={
                        dateEditable ? (value) => handleDateChange(row.id, value) : undefined
                      }
                      onBlur={dateEditable ? () => flushRowDate(row.id) : undefined}
                      readOnly={!dateEditable}
                      ariaLabel={`Row ${row.sortOrder} date`}
                    />
                  </PaperTd>
                  <PaperTd style={{ fontSize: "11px" }}>{row.text}</PaperTd>
                  <PaperTd style={{ textAlign: "center" }}>
                    <span style={{ display: "inline-flex", gap: "10px", alignItems: "center" }}>
                      <span>
                        <TickBox
                          checked={mark === "COMPLETE"}
                          readOnly={!markEditable}
                          onCheckedChange={
                            markEditable
                              ? () => setMarks((prev) => ({ ...prev, [row.id]: "COMPLETE" }))
                              : undefined
                          }
                          ariaLabel={`Row ${row.sortOrder} complete`}
                        />{" "}
                        C
                      </span>
                      <span>
                        <TickBox
                          checked={mark === "INCOMPLETE"}
                          readOnly={!markEditable}
                          onCheckedChange={
                            markEditable
                              ? () => setMarks((prev) => ({ ...prev, [row.id]: "INCOMPLETE" }))
                              : undefined
                          }
                          ariaLabel={`Row ${row.sortOrder} incomplete`}
                        />{" "}
                        I
                      </span>
                    </span>
                  </PaperTd>
                  <PaperTd style={{ fontSize: "10px" }}>
                    {row.studentSign ? (
                      <>
                        {signedBy(row.studentSign.name, row.studentSign.at)}
                        {canConfirm && isDirty ? (
                          <div style={{ marginTop: "4px" }}>
                            <ActionButton disabled={isBusy} onClick={() => void confirm(row)}>
                              {isBusy
                                ? "Saving…"
                                : row.status === "GUIDE_VERIFIED"
                                  ? "Re-confirm"
                                  : "Save"}
                            </ActionButton>
                          </div>
                        ) : null}
                      </>
                    ) : canConfirm ? (
                      <ActionButton disabled={isBusy} onClick={() => void confirm(row)}>
                        {isBusy ? "Confirming…" : "Confirm"}
                      </ActionButton>
                    ) : (
                      ""
                    )}
                  </PaperTd>
                  <PaperTd style={{ fontSize: "10px" }}>
                    {row.guideSign ? (
                      signedBy(row.guideSign.name, row.guideSign.at)
                    ) : canVerify ? (
                      <ActionButton disabled={isBusy} onClick={() => void verify(row)}>
                        {isBusy ? "Verifying…" : "Verify"}
                      </ActionButton>
                    ) : (
                      ""
                    )}
                  </PaperTd>
                </PaperRow>
              );
            })}
          </PaperBody>
        </PaperTable>

        <p className="paper-serif" style={{ marginTop: "10px", fontSize: "11px" }}>
          {verified} of {rows.length} rows verified by the guide.
        </p>

        {!print && (mode === "student" || mode === "guide") && !editable ? (
          <p className="paper-serif" style={{ fontSize: "11px", fontStyle: "italic" }}>
            Activity charts unlock once the HOD approves the group and assigns a guide.
          </p>
        ) : null}
        {mode === "student" && editable ? (
          <p className="paper-serif" style={{ fontSize: "11px", fontStyle: "italic" }}>
            Confirming a guide-verified row clears the guide sign and asks for a fresh
            verification.
          </p>
        ) : null}
        {mode === "guide" &&
        rows.some((row) => row.status === "PLANNED") &&
        editable ? (
          <p className="paper-serif" style={{ fontSize: "11px", fontStyle: "italic" }}>
            Rows the students have not confirmed yet cannot be verified.
          </p>
        ) : null}
      </PaperPage>
    );
  }

  const sheet = renderSheet();

  if (print) {
    return <>{sheet}</>;
  }

  const done = rows.filter((row) => row.status === "GUIDE_VERIFIED").length;
  const started = rows.filter((row) => row.status !== "PLANNED").length;
  const dot: CompletionDot =
    rows.length > 0 && done === rows.length ? "full" : started > 0 ? "half" : "empty";

  return (
    <SheetViewer
      heading={
        groupNo
          ? `Activity chart · ${ACTIVITY_MONTH_LABELS[month]} · Group ${groupNo}`
          : `Activity chart · ${ACTIVITY_MONTH_LABELS[month]}`
      }
      sections={[
        {
          key: month,
          label: `${ACTIVITY_MONTH_LABELS[month]} (${done}/${rows.length} verified)`,
          dot,
          content: sheet,
        },
      ]}
      saveStatus={<SaveBadge status={status} message={message} />}
      pdfButton={
        <a
          className="rounded bg-neutral-900 px-3 py-1 text-white"
          href={printHref}
          target="_blank"
          rel="noreferrer"
        >
          Print / PDF
        </a>
      }
    />
  );
}
