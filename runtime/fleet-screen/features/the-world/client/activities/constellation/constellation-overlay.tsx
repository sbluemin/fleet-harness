import { useMemo, useState } from "react";

import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  CONSTELLATION_SEASONS,
  CONSTELLATION_TEXT,
  listSavedConstellations,
  makeConstellationNoteId,
  MAX_CONSTELLATION_NAME_LEN,
  MAX_CONSTELLATIONS_PER_SEASON,
  pickConstellationText,
  pickNextConstellationSlot,
  sanitizeConstellationName,
  SEASONAL_SKIES,
  serializeConstellationNote,
  toggleEdgeInList,
  type ConstellationEdge,
  type ConstellationLocalizedText,
  type ConstellationSeason,
  type SavedConstellation,
} from "./constellation-data.js";
import "./constellation.css";

export interface ConstellationOverlayStorage {
  readonly notes: Readonly<Record<string, string>>;
  mutate(mutation: {
    readonly recordOps?: readonly { readonly id: string; readonly mode: "set" | "max" | "add"; readonly value: number }[] | undefined;
    readonly noteOps?: readonly { readonly id: string; readonly value: string | null }[] | undefined;
  }): Promise<{ readonly applied: boolean; readonly reason?: string | undefined }>;
}

export interface ConstellationOverlayProps {
  readonly locale: string | undefined;
  readonly currentSeason: ConstellationSeason;
  readonly nightFactor: number;
  readonly storage: ConstellationOverlayStorage;
  readonly onClose: () => void;
  readonly onSkyChanged?: (notes: Readonly<Record<string, string>>, season: ConstellationSeason) => void;
  readonly onPlaySfx?: (kind: "select" | "chime" | "sparkle" | "pop") => void;
  readonly onToast?: (text: ConstellationLocalizedText) => void;
}

const VIEWBOX_SIZE = 440;

function computeConstellationCenter(
  edges: readonly ConstellationEdge[],
  season: ConstellationSeason,
): { readonly x: number; readonly y: number } | null {
  const sky = SEASONAL_SKIES[season];
  const indices = new Set<number>();
  for (const [a, b] of edges) {
    indices.add(a);
    indices.add(b);
  }
  if (indices.size === 0) return null;
  let sx = 0;
  let sy = 0;
  let minY = 1;
  for (const idx of indices) {
    const star = sky.stars[idx];
    if (!star) continue;
    sx += star.x;
    sy += star.y;
    if (star.y < minY) minY = star.y;
  }
  return {
    x: (sx / indices.size) * VIEWBOX_SIZE,
    y: Math.max(44, minY * VIEWBOX_SIZE - 14),
  };
}

export function ConstellationOverlay({
  locale,
  currentSeason,
  nightFactor,
  storage,
  onClose,
  onSkyChanged,
  onPlaySfx,
  onToast,
}: ConstellationOverlayProps) {
  const [season, setSeason] = useState<ConstellationSeason>(currentSeason);
  const [selectedStar, setSelectedStar] = useState<number | null>(null);
  const [hoveredStar, setHoveredStar] = useState<number | null>(null);
  const [draftEdges, setDraftEdges] = useState<readonly ConstellationEdge[]>([]);
  const [draftName, setDraftName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const t = (text: ConstellationLocalizedText) => pickConstellationText(text, locale);
  const sky = SEASONAL_SKIES[season];
  const savedList = useMemo(
    () => listSavedConstellations(storage.notes, season),
    [storage.notes, season],
  );

  const handleSelectSeason = (nextSeason: ConstellationSeason) => {
    if (saving || nextSeason === season) return;
    setSeason(nextSeason);
    setSelectedStar(null);
    setHoveredStar(null);
    setDraftEdges([]);
    setDraftName("");
    setEditingId(null);
    onPlaySfx?.("select");
  };

  const handleStarClick = (index: number) => {
    if (saving) return;
    if (selectedStar === null) {
      setSelectedStar(index);
      onPlaySfx?.("select");
      return;
    }
    if (selectedStar === index) {
      setSelectedStar(null);
      return;
    }
    const nextEdges = toggleEdgeInList(draftEdges, selectedStar, index);
    setDraftEdges(nextEdges);
    setSelectedStar(index);
    onPlaySfx?.("chime");
  };

  const handleUndo = () => {
    if (saving || draftEdges.length === 0) return;
    setDraftEdges(draftEdges.slice(0, -1));
    onPlaySfx?.("select");
  };

  const handleClearDraft = () => {
    if (saving) return;
    setDraftEdges([]);
    setSelectedStar(null);
    if (!editingId) setDraftName("");
    onPlaySfx?.("select");
  };

  const handleStartNew = () => {
    if (saving) return;
    setEditingId(null);
    setDraftEdges([]);
    setDraftName("");
    setSelectedStar(null);
    onPlaySfx?.("select");
  };

  const handleEditSaved = (item: SavedConstellation) => {
    if (saving) return;
    setEditingId(item.id);
    setDraftName(item.name);
    setDraftEdges(item.edges);
    setSelectedStar(null);
    onPlaySfx?.("select");
  };

  const handleSave = async () => {
    if (saving) return;
    if (draftEdges.length === 0) {
      onToast?.(CONSTELLATION_TEXT.needEdgesToast);
      return;
    }
    const cleanName = sanitizeConstellationName(draftName);
    if (!cleanName) {
      onToast?.(CONSTELLATION_TEXT.needNameToast);
      return;
    }

    let targetId = editingId;
    if (!targetId) {
      const slot = pickNextConstellationSlot(storage.notes, season);
      if (slot === null) {
        onToast?.(CONSTELLATION_TEXT.slotsFullToast);
        return;
      }
      targetId = makeConstellationNoteId(season, slot);
    }

    const encoded = serializeConstellationNote(cleanName, draftEdges);
    if (!encoded) {
      onToast?.(CONSTELLATION_TEXT.needNameToast);
      return;
    }

    setSaving(true);
    try {
      const result = await storage.mutate({
        noteOps: [{ id: targetId, value: encoded }],
        recordOps: [{ id: targetId, mode: "set", value: draftEdges.length }],
      });
      if (!result.applied) {
        onToast?.(CONSTELLATION_TEXT.saveFailedToast);
        return;
      }
      const nextNotes = { ...storage.notes, [targetId]: encoded };
      onSkyChanged?.(nextNotes, season);
      onPlaySfx?.("sparkle");
      onToast?.(CONSTELLATION_TEXT.savedToast(cleanName));
      setEditingId(null);
      setDraftEdges([]);
      setDraftName("");
      setSelectedStar(null);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: SavedConstellation) => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await storage.mutate({
        noteOps: [{ id: item.id, value: null }],
        recordOps: [{ id: item.id, mode: "set", value: 0 }],
      });
      if (!result.applied) return;
      const nextNotes = { ...storage.notes };
      delete nextNotes[item.id];
      onSkyChanged?.(nextNotes, season);
      if (editingId === item.id) {
        setEditingId(null);
        setDraftEdges([]);
        setDraftName("");
      }
      onPlaySfx?.("select");
      onToast?.(CONSTELLATION_TEXT.deletedToast(item.name));
    } finally {
      setSaving(false);
    }
  };

  const connectedDraftStars = useMemo(() => {
    const set = new Set<number>();
    for (const [a, b] of draftEdges) {
      set.add(a);
      set.add(b);
    }
    return set;
  }, [draftEdges]);

  return (
    <div
      className="the-world-constellation-backdrop"
      role="dialog"
      aria-label={t(CONSTELLATION_TEXT.title)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="the-world-constellation-layout">
        {/* ── 좌측: 원형 황동 망원경 접안 시야 ── */}
        <div className="the-world-constellation-scope-wrap">
          <div className="the-world-constellation-scope-ring">
            <svg
              className="the-world-constellation-svg"
              viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
              role="img"
              aria-label={t(sky.skyTitle)}
            >
              <defs>
                <clipPath id="the-world-scope-aperture">
                  <circle cx={VIEWBOX_SIZE / 2} cy={VIEWBOX_SIZE / 2} r={VIEWBOX_SIZE / 2 - 8} />
                </clipPath>
              </defs>

              {/* 망원경 조준 원 & 눈금 */}
              <g clipPath="url(#the-world-scope-aperture)">
                <circle
                  className="the-world-constellation-aperture-bg"
                  cx={VIEWBOX_SIZE / 2}
                  cy={VIEWBOX_SIZE / 2}
                  r={VIEWBOX_SIZE / 2 - 8}
                />
                <circle
                  className="the-world-constellation-reticle"
                  cx={VIEWBOX_SIZE / 2}
                  cy={VIEWBOX_SIZE / 2}
                  r={148}
                />
                <circle
                  className="the-world-constellation-reticle"
                  cx={VIEWBOX_SIZE / 2}
                  cy={VIEWBOX_SIZE / 2}
                  r={74}
                />
                <line
                  className="the-world-constellation-reticle"
                  x1={22}
                  y1={VIEWBOX_SIZE / 2}
                  x2={VIEWBOX_SIZE - 22}
                  y2={VIEWBOX_SIZE / 2}
                />
                <line
                  className="the-world-constellation-reticle"
                  x1={VIEWBOX_SIZE / 2}
                  y1={22}
                  x2={VIEWBOX_SIZE / 2}
                  y2={VIEWBOX_SIZE - 22}
                />

                {/* 배경 잔별 */}
                {sky.backgroundStars.map((bg, idx) => (
                  <circle
                    key={idx}
                    className="the-world-constellation-bg-star"
                    cx={bg.x * VIEWBOX_SIZE}
                    cy={bg.y * VIEWBOX_SIZE}
                    r={bg.r}
                    opacity={bg.opacity}
                  />
                ))}

                {/* 이미 저장된 별자리 선 + 이름 라벨 */}
                {savedList.map((item) => {
                  const isBeingEdited = editingId === item.id;
                  if (isBeingEdited) return null;
                  const labelPos = computeConstellationCenter(item.edges, season);
                  return (
                    <g key={item.id} className="the-world-constellation-saved-group">
                      {item.edges.map(([a, b]) => {
                        const sa = sky.stars[a];
                        const sb = sky.stars[b];
                        if (!sa || !sb) return null;
                        return (
                          <line
                            key={`${a}-${b}`}
                            className="the-world-constellation-saved-line"
                            x1={sa.x * VIEWBOX_SIZE}
                            y1={sa.y * VIEWBOX_SIZE}
                            x2={sb.x * VIEWBOX_SIZE}
                            y2={sb.y * VIEWBOX_SIZE}
                          />
                        );
                      })}
                      {labelPos && (
                        <text
                          className="the-world-constellation-saved-name"
                          x={labelPos.x}
                          y={labelPos.y}
                          textAnchor="middle"
                        >
                          {item.name}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* 현재 그리는 중인 별자리 선 */}
                {draftEdges.map(([a, b]) => {
                  const sa = sky.stars[a];
                  const sb = sky.stars[b];
                  if (!sa || !sb) return null;
                  return (
                    <line
                      key={`draft-${a}-${b}`}
                      className="the-world-constellation-draft-line"
                      x1={sa.x * VIEWBOX_SIZE}
                      y1={sa.y * VIEWBOX_SIZE}
                      x2={sb.x * VIEWBOX_SIZE}
                      y2={sb.y * VIEWBOX_SIZE}
                    />
                  );
                })}

                {/* 선택된 별에서 호버 중인 별까지의 미리보기 점선 */}
                {selectedStar !== null && hoveredStar !== null && selectedStar !== hoveredStar && (
                  <line
                    className="the-world-constellation-preview-line"
                    x1={sky.stars[selectedStar]!.x * VIEWBOX_SIZE}
                    y1={sky.stars[selectedStar]!.y * VIEWBOX_SIZE}
                    x2={sky.stars[hoveredStar]!.x * VIEWBOX_SIZE}
                    y2={sky.stars[hoveredStar]!.y * VIEWBOX_SIZE}
                  />
                )}

                {/* 클릭 가능한 계절별 밝은 별들 */}
                {sky.stars.map((star) => {
                  const cx = star.x * VIEWBOX_SIZE;
                  const cy = star.y * VIEWBOX_SIZE;
                  const isSelected = selectedStar === star.index;
                  const isConnected = connectedDraftStars.has(star.index);
                  const coreR = star.mag === 1 ? 5.2 : star.mag === 2 ? 3.8 : 2.9;
                  return (
                    <g
                      key={star.index}
                      className={`the-world-constellation-star is-tint-${star.tint}${isSelected ? " is-selected" : ""}${isConnected ? " is-connected" : ""}`}
                      role="button"
                      tabIndex={0}
                      aria-label={`Star ${star.index + 1}`}
                      onClick={() => handleStarClick(star.index)}
                      onMouseEnter={() => setHoveredStar(star.index)}
                      onMouseLeave={() => setHoveredStar((cur) => (cur === star.index ? null : cur))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          handleStarClick(star.index);
                        }
                      }}
                    >
                      <circle className="the-world-constellation-star-hit" cx={cx} cy={cy} r={16} />
                      <circle className="the-world-constellation-star-halo" cx={cx} cy={cy} r={coreR * 2.4} />
                      {isSelected && (
                        <circle className="the-world-constellation-star-ring" cx={cx} cy={cy} r={coreR + 6} />
                      )}
                      <circle className="the-world-constellation-star-core" cx={cx} cy={cy} r={coreR} />
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>
          <div className="the-world-constellation-sky-caption">
            <span className="the-world-constellation-sky-title">{t(sky.skyTitle)}</span>
            <span className="the-world-constellation-sky-note">
              {nightFactor < 0.35 ? t(CONSTELLATION_TEXT.daylightHint) : t(sky.skyNote)}
            </span>
          </div>
        </div>

        {/* ── 우측: 계절 하늘 선택 · 별자리 이름 짓기 · 저장 목록 ── */}
        <aside className="the-world-constellation-panel">
          <div className="the-world-crest" />
          <header className="the-world-constellation-header">
            <div className="the-world-constellation-title-wrap">
              <WorldIcon name="sparkle" size={16} tone="amber" />
              <h3 className="the-world-constellation-title">{t(CONSTELLATION_TEXT.title)}</h3>
            </div>
            <button
              type="button"
              className="the-world-constellation-close"
              onClick={onClose}
              aria-label={t(CONSTELLATION_TEXT.closeButton)}
            >
              <WorldIcon name="close" size={14} />
            </button>
          </header>

          <div className="the-world-constellation-seasons" role="tablist">
            {CONSTELLATION_SEASONS.map((s) => {
              const active = s === season;
              const isCurrent = s === currentSeason;
              return (
                <button
                  key={s}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={saving}
                  className={`the-world-constellation-season-btn${active ? " is-selected" : ""}`}
                  onClick={() => handleSelectSeason(s)}
                >
                  <span>{t(SEASONAL_SKIES[s].label)}</span>
                  {isCurrent && (
                    <span className="the-world-constellation-now-dot" title={t(CONSTELLATION_TEXT.currentSeasonBadge)} />
                  )}
                </button>
              );
            })}
          </div>

          <p className="the-world-constellation-hint">{t(CONSTELLATION_TEXT.instructions)}</p>

          <div className="the-world-constellation-editor">
            <div className="the-world-constellation-editor-meta">
              <span>{t(CONSTELLATION_TEXT.edgeCountLabel(draftEdges.length))}</span>
              <div className="the-world-constellation-editor-tools">
                <button
                  type="button"
                  className="the-world-constellation-ghost-btn"
                  disabled={saving || draftEdges.length === 0}
                  onClick={handleUndo}
                >
                  {t(CONSTELLATION_TEXT.undoButton)}
                </button>
                <button
                  type="button"
                  className="the-world-constellation-ghost-btn"
                  disabled={saving || (draftEdges.length === 0 && !editingId)}
                  onClick={handleClearDraft}
                >
                  {t(CONSTELLATION_TEXT.clearButton)}
                </button>
                {editingId && (
                  <button
                    type="button"
                    className="the-world-constellation-ghost-btn"
                    disabled={saving}
                    onClick={handleStartNew}
                  >
                    {t(CONSTELLATION_TEXT.newButton)}
                  </button>
                )}
              </div>
            </div>

            <form
              className="the-world-constellation-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSave();
              }}
            >
              <input
                type="text"
                className="the-world-constellation-input"
                value={draftName}
                maxLength={MAX_CONSTELLATION_NAME_LEN}
                disabled={saving}
                placeholder={t(CONSTELLATION_TEXT.namePlaceholder)}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") {
                    e.stopPropagation();
                  }
                }}
              />
              <button
                type="submit"
                className="the-world-constellation-save-btn"
                disabled={saving || draftEdges.length === 0 || sanitizeConstellationName(draftName).length === 0}
              >
                {editingId ? t(CONSTELLATION_TEXT.updateButton) : t(CONSTELLATION_TEXT.saveButton)}
              </button>
            </form>
          </div>

          <section className="the-world-constellation-saved">
            <div className="the-world-constellation-saved-title">
              {t(CONSTELLATION_TEXT.savedHeading(savedList.length, MAX_CONSTELLATIONS_PER_SEASON))}
            </div>
            {savedList.length === 0 ? (
              <p className="the-world-constellation-empty">{t(CONSTELLATION_TEXT.emptySaved)}</p>
            ) : (
              <ul className="the-world-constellation-list">
                {savedList.map((item) => {
                  const isEditing = editingId === item.id;
                  return (
                    <li
                      key={item.id}
                      className={`the-world-constellation-item${isEditing ? " is-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="the-world-constellation-item-main"
                        disabled={saving}
                        onClick={() => handleEditSaved(item)}
                      >
                        <WorldIcon name="sparkle" size={12} tone="amber" />
                        <span className="the-world-constellation-item-name">{item.name}</span>
                        <span className="the-world-constellation-item-count">
                          {t(CONSTELLATION_TEXT.edgeCountLabel(item.edges.length))}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="the-world-constellation-item-del"
                        aria-label={`${item.name} ${t(CONSTELLATION_TEXT.deleteButton)}`}
                        disabled={saving}
                        onClick={() => {
                          void handleDelete(item);
                        }}
                      >
                        <WorldIcon name="close" size={12} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <footer className="the-world-constellation-footer">
            <button
              type="button"
              className="the-world-constellation-exit-btn"
              onClick={onClose}
            >
              {t(CONSTELLATION_TEXT.closeButton)}
            </button>
          </footer>
        </aside>
      </div>
    </div>
  );
}
