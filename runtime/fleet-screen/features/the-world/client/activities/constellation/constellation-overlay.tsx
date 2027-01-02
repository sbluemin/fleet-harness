import { useMemo, useState } from "react";

import { PlayCard, PlayRow } from "../../surfaces/acts/play-card.js";
import { KitButton, KitField, KitSeg } from "../../surfaces/kit/world-kit.js";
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

  const ready = draftEdges.length > 0 && sanitizeConstellationName(draftName).length > 0;
  return (
    <PlayCard locale={locale?.toLowerCase().startsWith("en") ? "en" : "ko"} icon="moon" name={t(CONSTELLATION_TEXT.title)} onClose={onClose}
      line={t(draftEdges.length > 0 ? CONSTELLATION_TEXT.edgeCountLabel(draftEdges.length) : CONSTELLATION_TEXT.instructions)}
      action={(
        <KitButton type="submit" form="twk-acts-constellation" size="lg" tone="pri" disabled={saving || !ready}>
          {t(editingId ? CONSTELLATION_TEXT.updateButton : CONSTELLATION_TEXT.saveButton)}
        </KitButton>
      )}>
      <KitSeg value={season} label={t(CONSTELLATION_TEXT.seasons)} onChange={handleSelectSeason}
        options={CONSTELLATION_SEASONS.map((value) => ({
          value, label: t(SEASONAL_SKIES[value].label), count: value === currentSeason ? t(CONSTELLATION_TEXT.currentSeasonBadge) : undefined,
        }))} />
      <svg
        className="twk-acts-sky"
        viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
        role="group"
        aria-label={t(sky.skyTitle)}
      >
        <g>
          {/* 배경 잔별 */}
          {sky.backgroundStars.map((bg, idx) => (
            <circle
              key={idx}
              className="twk-acts-sky-bg-star"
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
              <g key={item.id} className="twk-acts-sky-saved-group">
                {item.edges.map(([a, b]) => {
                  const sa = sky.stars[a];
                  const sb = sky.stars[b];
                  if (!sa || !sb) return null;
                  return (
                    <line
                      key={`${a}-${b}`}
                      className="twk-acts-sky-saved-line"
                      x1={sa.x * VIEWBOX_SIZE}
                      y1={sa.y * VIEWBOX_SIZE}
                      x2={sb.x * VIEWBOX_SIZE}
                      y2={sb.y * VIEWBOX_SIZE}
                    />
                  );
                })}
                {labelPos && (
                  <text
                    className="twk-acts-sky-saved-name"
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
                className="twk-acts-sky-draft-line"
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
              className="twk-acts-sky-preview-line"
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
                className={`twk-acts-sky-star${isSelected ? " is-selected" : ""}${isConnected ? " is-connected" : ""}`}
                role="button"
                tabIndex={0}
                aria-label={`${t(CONSTELLATION_TEXT.star)} ${star.index + 1}`}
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
                <circle className="twk-acts-sky-star-hit" cx={cx} cy={cy} r={18} />
                <circle className="twk-acts-sky-star-halo" cx={cx} cy={cy} r={coreR * 2.4} />
                {isSelected && (
                  <circle className="twk-acts-sky-star-ring" cx={cx} cy={cy} r={coreR + 6} />
                )}
                <circle className="twk-acts-sky-star-core" cx={cx} cy={cy} r={coreR} />
              </g>
            );
          })}
        </g>
      </svg>
      <form id="twk-acts-constellation" className="twk-fx twk-acts-pad" onSubmit={(event) => { event.preventDefault(); void handleSave(); }}>
        <KitField icon={null} value={draftName} onChange={setDraftName} label={t(CONSTELLATION_TEXT.nameLabel)} placeholder={t(CONSTELLATION_TEXT.namePlaceholder)}
          maxLength={MAX_CONSTELLATION_NAME_LEN} disabled={saving} onKeyDown={(event) => { if (event.key !== "Escape") event.stopPropagation(); }} />
        <KitButton icon="retry" label={t(CONSTELLATION_TEXT.undoButton)} disabled={saving || draftEdges.length === 0} onClick={handleUndo} />
      </form>
      {draftEdges.length > 0 || editingId ? (
        <div className="twk-acts-wrap">
          <KitButton size="sm" tone="soft" disabled={saving} onClick={handleClearDraft}>{t(CONSTELLATION_TEXT.clearButton)}</KitButton>
          {editingId ? <KitButton size="sm" tone="soft" disabled={saving} onClick={handleStartNew}>{t(CONSTELLATION_TEXT.newButton)}</KitButton> : null}
        </div>
      ) : null}
      {savedList.length > 0 ? <div className="twk-cap">{t(CONSTELLATION_TEXT.savedHeading(savedList.length, MAX_CONSTELLATIONS_PER_SEASON))}</div> : null}
      {savedList.map((item) => (
        <PlayRow key={item.id} art={<WorldIcon name="sparkle" size={14} />} name={item.name} note={t(CONSTELLATION_TEXT.edgeCountLabel(item.edges.length))}
          on={editingId === item.id} disabled={saving} onPress={() => handleEditSaved(item)}
          end={<KitButton size="sm" icon="close" label={`${item.name} ${t(CONSTELLATION_TEXT.deleteButton)}`} disabled={saving} onClick={() => { void handleDelete(item); }} />} />
      ))}
    </PlayCard>
  );
}
