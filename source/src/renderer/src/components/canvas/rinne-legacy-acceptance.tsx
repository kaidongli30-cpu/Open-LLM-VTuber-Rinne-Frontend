import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

interface AcceptanceExpression {
  portraitSuffix: number;
  label: string;
}

interface ResolvedAcceptanceExpression extends AcceptanceExpression {
  portraitId: number;
}

interface RinneLegacyAcceptancePanelProps {
  ready: boolean;
  defaultPortraitId: number;
  outfitDisplayName: string;
  onSelectEmotion: (emotion: string) => Promise<number | null>;
  onSetMouthLevel: (level: number) => void;
  onSetSpeechDemo: (enabled: boolean) => void;
}

const EXPRESSIONS: readonly AcceptanceExpression[] = Object.freeze([
  { portraitSuffix: 1, label: "thinking" },
  { portraitSuffix: 2, label: "neutral" },
  { portraitSuffix: 3, label: "confused" },
  { portraitSuffix: 4, label: "gentle" },
  { portraitSuffix: 5, label: "awkward" },
  { portraitSuffix: 6, label: "happy" },
  { portraitSuffix: 7, label: "worried" },
  { portraitSuffix: 8, label: "surprised" },
  { portraitSuffix: 9, label: "dissatisfaction" },
  { portraitSuffix: 10, label: "flustered" },
  { portraitSuffix: 11, label: "sad" },
  { portraitSuffix: 12, label: "embarrassed" },
  { portraitSuffix: 13, label: "shy" },
  { portraitSuffix: 14, label: "uneasy" },
  { portraitSuffix: 15, label: "angry" },
]);

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

export function RinneLegacyAcceptancePanel({
  ready,
  defaultPortraitId,
  outfitDisplayName,
  onSelectEmotion,
  onSetMouthLevel,
  onSetSpeechDemo,
}: RinneLegacyAcceptancePanelProps) {
  const { t } = useTranslation();
  const portraitFamily = defaultPortraitId - (defaultPortraitId % 100);
  const expressions = EXPRESSIONS.map((expression) => ({
    ...expression,
    portraitId: portraitFamily + expression.portraitSuffix,
  }));
  const shyPortraitId = portraitFamily + 13;
  const shyMouthPortraitId = portraitFamily + 4;
  const [selected, setSelected] = useState("neutral");
  const [status, setStatus] = useState<{ key: string; values?: Record<string, string | number> }>({ key: "waiting" });
  const [cycling, setCycling] = useState(false);
  const [speechDemo, setSpeechDemo] = useState(false);
  const [mouthLevel, setMouthLevel] = useState(0);
  const cycleToken = useRef(0);

  useEffect(() => {
    if (ready) setStatus({ key: "ready" });
  }, [ready]);

  useEffect(
    () => () => {
      cycleToken.current += 1;
      try {
        onSetSpeechDemo(false);
      } catch {
        // The parent runtime may already be disposing after a fatal fallback.
      }
      window.api?.updateComponentHover?.("rinne-legacy-acceptance", false);
    },
    [onSetSpeechDemo],
  );

  const choose = useCallback(
    async (expression: ResolvedAcceptanceExpression) => {
      setStatus({ key: "loading", values: { id: expression.portraitId, label: expression.label } });
      try {
        const portraitId = await onSelectEmotion(expression.label);
        if (portraitId !== expression.portraitId) {
          throw new Error(
            t("offlinePreview.unexpected", { label: expression.label, id: portraitId ?? "null" }),
          );
        }
        setSelected(expression.label);
        setStatus({ key: "verified", values: { id: expression.portraitId, label: expression.label } });
      } catch (error) {
        setStatus({ key: "failed", values: { detail: messageFrom(error) } });
        throw error;
      }
    },
    [onSelectEmotion, t],
  );

  const cycleAll = async () => {
    const token = cycleToken.current + 1;
    cycleToken.current = token;
    setCycling(true);
    try {
      for (const expression of expressions) {
        if (cycleToken.current !== token) break;
        await choose(expression);
        await wait(850);
      }
      if (cycleToken.current === token) setStatus({ key: "cycleDone" });
    } catch {
      // choose already reports the exact failure in the panel.
    } finally {
      if (cycleToken.current === token) setCycling(false);
    }
  };

  const toggleSpeechDemo = () => {
    const enabled = !speechDemo;
    try {
      onSetSpeechDemo(enabled);
      setSpeechDemo(enabled);
      setStatus({ key: enabled ? "speechOn" : "speechOff" });
    } catch (error) {
      setStatus({ key: "failed", values: { detail: messageFrom(error) } });
    }
  };

  const changeMouthLevel = (value: number) => {
    try {
      if (speechDemo) {
        onSetSpeechDemo(false);
        setSpeechDemo(false);
      }
      onSetMouthLevel(value);
      setMouthLevel(value);
      setStatus({ key: "mouthStatus", values: { value: Math.round(value * 100) } });
    } catch (error) {
      setStatus({ key: "failed", values: { detail: messageFrom(error) } });
    }
  };

  return createPortal(
    <section
      aria-label={t("offlinePreview.panel")}
      style={{
        position: "fixed",
        top: 20,
        right: 20,
        zIndex: 3000,
        width: 410,
        maxHeight: "calc(100vh - 40px)",
        overflowY: "auto",
        padding: 18,
        border: "1px solid rgba(255, 194, 220, 0.75)",
        borderRadius: 16,
        background: "rgba(28, 19, 31, 0.94)",
        color: "#fff7fb",
        boxShadow: "0 14px 38px rgba(0, 0, 0, 0.42)",
        pointerEvents: "auto",
        fontFamily: "system-ui, sans-serif",
      }}
      onPointerEnter={() =>
        window.api?.updateComponentHover?.("rinne-legacy-acceptance", true)
      }
      onPointerLeave={() =>
        window.api?.updateComponentHover?.("rinne-legacy-acceptance", false)
      }
    >
      <div style={{ fontSize: 18, fontWeight: 700 }}>
        {t("offlinePreview.title", { outfit: outfitDisplayName })}
      </div>
      <p style={{ margin: "8px 0 14px", color: "#d9c6d3", lineHeight: 1.45 }}>
        {t("offlinePreview.intro")}
      </p>
      <button
        type="button"
        disabled={!ready || cycling}
        onClick={() => void cycleAll()}
        style={{
          width: "100%",
          padding: "10px 12px",
          marginBottom: 12,
          border: 0,
          borderRadius: 10,
          background: "#c94f88",
          color: "white",
          fontWeight: 700,
          cursor: ready && !cycling ? "pointer" : "not-allowed",
        }}
      >
        {t(cycling ? "offlinePreview.cycling" : "offlinePreview.cycle")}
      </button>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          gap: 7,
        }}
      >
        {expressions.map((expression) => (
          <button
            key={expression.portraitId}
            type="button"
            disabled={!ready || cycling}
            aria-pressed={selected === expression.label}
            onClick={() => void choose(expression).catch(() => {})}
            style={{
              minHeight: 54,
              padding: "6px 4px",
              border: `1px solid ${
                selected === expression.label ? "#ff88bd" : "#624b5e"
              }`,
              borderRadius: 9,
              background: selected === expression.label ? "#6d3352" : "#302530",
              color: "#fff7fb",
              cursor: ready && !cycling ? "pointer" : "not-allowed",
              fontSize: 12,
              lineHeight: 1.25,
            }}
          >
            <span style={{ display: "block", fontWeight: 700 }}>
              {expression.label}
            </span>
            {`MP${expression.portraitId} · `}
            {t(`offlineExpressions.${expression.label}`)}
          </button>
        ))}
      </div>
      <div
        style={{
          marginTop: 15,
          paddingTop: 13,
          borderTop: "1px solid #584654",
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 8 }}>
          {t("offlinePreview.shyTitle", { portrait: shyPortraitId, mouth: shyMouthPortraitId })}
        </div>
        <p style={{ margin: 0, color: "#d9c6d3", lineHeight: 1.4 }}>
          {t("offlinePreview.shyDetail", { portrait: shyPortraitId, mouth: shyMouthPortraitId })}
        </p>
      </div>
      <div
        style={{
          marginTop: 15,
          paddingTop: 13,
          borderTop: "1px solid #584654",
        }}
      >
        <button
          type="button"
          disabled={!ready}
          aria-pressed={speechDemo}
          onClick={toggleSpeechDemo}
          style={{
            width: "100%",
            padding: "9px 12px",
            border: "1px solid #875f78",
            borderRadius: 9,
            background: speechDemo ? "#844267" : "#302530",
            color: "#fff7fb",
            cursor: ready ? "pointer" : "not-allowed",
          }}
        >
          {t(speechDemo ? "offlinePreview.stopSpeech" : "offlinePreview.startSpeech")}
        </button>
        <label style={{ display: "block", marginTop: 12 }}>
          {t("offlinePreview.mouthValue", { value: Math.round(mouthLevel * 100) })}
          <input
            aria-label={t("offlinePreview.mouthLabel")}
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={mouthLevel}
            disabled={!ready}
            onChange={(event) => changeMouthLevel(Number(event.target.value))}
            style={{ display: "block", width: "100%", marginTop: 7 }}
          />
        </label>
      </div>
      <output
        aria-live="polite"
        style={{
          display: "block",
          marginTop: 13,
          color: "#f4bed8",
          lineHeight: 1.4,
        }}
      >
        {t(`offlinePreview.${status.key}`, {
          ...status.values,
          ...(status.key === "verified" ? { description: t(`offlineExpressions.${status.values?.label}`) } : {}),
        })}
      </output>
    </section>,
    document.body,
  );
}
