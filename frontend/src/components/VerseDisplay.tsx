import { useState, useEffect, useCallback, useRef } from 'react';
import type { VerseResult, Highlight, Note } from '../types/scriptures';
import {
  getHighlightsForChapter,
  getNotesForChapter,
  addHighlight,
  removeHighlight,
  addNote,
  updateNote,
  deleteNote,
  translateChapter,
} from '../hooks/useScriptures';
import { listen } from '@tauri-apps/api/event';
import { RelatedContent } from './RelatedContent';
import { ReadAloudControls } from './ReadAloudControls';
import { VerseToolbar } from './VerseToolbar';
import { NoteEditor } from './NoteEditor';
import { GoldDivider } from './Icons';
import { showToast } from './toastService';

interface SelectionRange {
  start: number;
  end: number;
  text: string;
}

interface ToolbarPosition {
  top: number;
  left: number;
}

interface VerseDisplayProps {
  verses: VerseResult[];
  bookTitle: string;
  chapterNumber: number | null;
  volumeTitle?: string;
  numChapters?: number;
  onChapterChange?: (chapter: number) => void;
  onBookClick?: () => void;
  onVolumeClick?: () => void;
  onNextBook?: () => void;
  onPrevBook?: () => void;
  /** Verse number to scroll to + flash once the chapter loads (search / go-to-ref). */
  scrollToVerse?: number | null;
  onScrolledToVerse?: () => void;
}

function renderHighlightedText(text: string, verseHighlights: Highlight[]): React.ReactNode {
  // Filter to sub-verse highlights (have offsets)
  const rangeHighlights = verseHighlights
    .filter((h) => h.start_offset != null && h.end_offset != null)
    .sort((a, b) => (a.start_offset ?? 0) - (b.start_offset ?? 0));

  // Check for whole-verse highlight
  const wholeVerse = verseHighlights.find((h) => h.start_offset == null);

  if (rangeHighlights.length === 0 && wholeVerse) {
    // Whole verse highlight (existing behavior)
    return <span className={`verse-highlighted-${wholeVerse.color}`}>{text}</span>;
  }

  if (rangeHighlights.length === 0) return text;

  // Build segments from range highlights
  const segments: React.ReactNode[] = [];
  let lastEnd = 0;

  for (const h of rangeHighlights) {
    const start = h.start_offset!;
    const end = h.end_offset!;

    // Add unhighlighted text before this range
    if (start > lastEnd) {
      segments.push(<span key={`gap-${lastEnd}`}>{text.slice(lastEnd, start)}</span>);
    }
    // Add highlighted range
    segments.push(
      <span key={h.id} className={`verse-highlight-inline verse-highlighted-${h.color}`}>
        {text.slice(start, end)}
      </span>
    );
    lastEnd = Math.max(lastEnd, end);
  }
  // Add remaining unhighlighted text
  if (lastEnd < text.length) {
    segments.push(<span key={`tail-${lastEnd}`}>{text.slice(lastEnd)}</span>);
  }

  // If there's also a whole-verse highlight, wrap everything in it
  if (wholeVerse) {
    return <span className={`verse-highlighted-${wholeVerse.color}`}>{segments}</span>;
  }

  return <>{segments}</>;
}

export function VerseDisplay({
  verses,
  bookTitle,
  chapterNumber,
  volumeTitle,
  numChapters,
  onChapterChange,
  onBookClick,
  onVolumeClick,
  onNextBook,
  onPrevBook,
  scrollToVerse,
  onScrolledToVerse,
}: VerseDisplayProps) {
  const [highlights, setHighlights] = useState<Map<number, Highlight[]>>(new Map());
  const [notes, setNotes] = useState<Map<number, Note>>(new Map());
  const [selectedVerseId, setSelectedVerseId] = useState<number | null>(null);
  const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(null);
  const [toolbarPosition, setToolbarPosition] = useState<ToolbarPosition | null>(null);
  const [editingNoteVerseId, setEditingNoteVerseId] = useState<number | null>(null);
  const [readingVerseId, setReadingVerseId] = useState<number | null>(null);

  // Listen for tts-verse-playing events to highlight + scroll to the current verse
  useEffect(() => {
    const unlisten = listen<{ verseId: number | null }>('tts-verse-playing', (event) => {
      const { verseId } = event.payload;
      setReadingVerseId(verseId);
      if (verseId != null) {
        const el = document.querySelector(`[data-verse-id="${verseId}"]`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    return () => { unlisten.then(fn => fn()); };
  }, []);

  // Translation state
  const [translations, setTranslations] = useState<Map<number, string>>(new Map());
  const [translating, setTranslating] = useState(false);
  const [activeLanguage, setActiveLanguage] = useState<string | null>(null);

  const LANGUAGES = ['Spanish', 'French', 'Portuguese', 'German', 'Italian', 'Chinese', 'Korean', 'Japanese', 'Russian', 'Arabic'];

  // Reset per-chapter state during render (React's "adjusting state when props
  // change" pattern) so no effect has to synchronously reset stale chapter data.
  const chapterKey = `${bookTitle}\n${chapterNumber ?? ''}`;
  const chapterKeyRef = useRef(chapterKey);
  const [prevChapterKey, setPrevChapterKey] = useState(chapterKey);
  if (prevChapterKey !== chapterKey) {
    setPrevChapterKey(chapterKey);
    setReadingVerseId(null);
    setTranslations(new Map());
    setActiveLanguage(null);
    setHighlights(new Map());
    setNotes(new Map());
  }

  const handleTranslate = useCallback(async (language: string) => {
    if (!bookTitle || chapterNumber == null) return;
    if (language === activeLanguage) {
      // Toggle off
      setTranslations(new Map());
      setActiveLanguage(null);
      return;
    }
    setTranslating(true);
    setActiveLanguage(language);
    const startKey = chapterKeyRef.current;
    try {
      const result = await translateChapter(bookTitle, chapterNumber, language);
      // Chapter changed while translating — drop the now-stale result.
      if (chapterKeyRef.current !== startKey) return;
      const map = new Map<number, string>();
      for (const t of result.translations) {
        if (t.translated_text) map.set(t.verse_id, t.translated_text);
      }
      setTranslations(map);
    } catch (err) {
      if (chapterKeyRef.current !== startKey) return;
      setTranslations(new Map());
      setActiveLanguage(null);
      const msg = err instanceof Error ? err.message : String(err);
      // Give a useful hint when the failure is the AI engine/model not being set up.
      showToast(
        /engine|mistral|model|ollama/i.test(msg)
          ? 'Translation needs the AI engine. Set it up in the Scripture Assistant.'
          : 'Translation failed. Please try again.',
        'error',
      );
    } finally {
      if (chapterKeyRef.current === startKey) setTranslating(false);
    }
  }, [bookTitle, chapterNumber, activeLanguage]);

  // Load highlights and notes when chapter changes
  useEffect(() => {
    chapterKeyRef.current = chapterKey;
    if (!bookTitle || chapterNumber == null) return;
    let cancelled = false;
    (async () => {
      try {
        const [hl, nt] = await Promise.all([
          getHighlightsForChapter(bookTitle, chapterNumber),
          getNotesForChapter(bookTitle, chapterNumber),
        ]);
        if (cancelled) return;
        // Group highlights by verse_id (multiple per verse now)
        const hlMap = new Map<number, Highlight[]>();
        for (const h of hl) {
          const existing = hlMap.get(h.verse_id) || [];
          existing.push(h);
          hlMap.set(h.verse_id, existing);
        }
        setHighlights(hlMap);
        setNotes(new Map(nt.map((n) => [n.verse_id, n])));
      } catch {
        // Silently fail -- highlights/notes are optional
      }
    })();

    return () => { cancelled = true; };
  }, [bookTitle, chapterNumber, chapterKey]);

  // Scroll to + briefly flash a target verse after navigation (search / go-to-ref).
  useEffect(() => {
    if (scrollToVerse == null || verses.length === 0) return;
    let flashTimer: ReturnType<typeof setTimeout> | null = null;
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-verse-number="${scrollToVerse}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('verse-flash');
        flashTimer = setTimeout(() => el.classList.remove('verse-flash'), 1800);
      }
      onScrolledToVerse?.();
    }, 80);
    return () => {
      clearTimeout(t);
      if (flashTimer) clearTimeout(flashTimer);
    };
  }, [scrollToVerse, verses, onScrolledToVerse]);

  // Text selection handler for sub-verse highlighting
  const handleMouseUp = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;

    const range = selection.getRangeAt(0);
    // Find the verse element containing the selection
    const verseEl = (range.startContainer.parentElement)?.closest('[data-verse-id]') as HTMLElement | null;
    if (!verseEl) return;

    const verseId = Number(verseEl.getAttribute('data-verse-id'));
    const verseText = verseEl.getAttribute('data-verse-text') || '';
    const selectedText = selection.toString().trim();
    if (!selectedText) return;

    // Offset of the selection start within the verse text, computed by walking
    // the verse's text nodes. `indexOf` would mis-target text that appears
    // more than once in the verse.
    const leadingWs = selection.toString().length - selection.toString().trimStart().length;
    let start = -1;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const walker = document.createTreeWalker(verseEl, NodeFilter.SHOW_TEXT, {
        // Skip the verse-number <sup> — its text isn't part of the verse body.
        acceptNode: (n) =>
          n.parentElement?.closest('.verse-number')
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      });
      let offset = 0;
      let node = walker.nextNode();
      while (node) {
        if (node === range.startContainer) {
          start = offset + range.startOffset;
          break;
        }
        offset += node.textContent?.length ?? 0;
        node = walker.nextNode();
      }
    }
    if (start < 0) {
      // Fallback for selections starting on an element boundary
      start = verseText.indexOf(selectedText);
    }

    if (start >= 0) {
      start += leadingWs; // trim() stripped leading whitespace from the selection
      const end = start + selectedText.length;
      setSelectedVerseId(verseId);
      setSelectionRange({ start, end, text: selectedText });
      // Position toolbar near selection
      const rect = range.getBoundingClientRect();
      setToolbarPosition({ top: rect.top - 50, left: rect.left });
    }
  }, []);

  // Close toolbar when clicking outside (only if no text selection)
  const handleVerseClick = useCallback((verseId: number) => {
    const selection = window.getSelection();
    // Don't toggle toolbar if user just selected text (handleMouseUp will handle it)
    if (selection && !selection.isCollapsed) return;

    setSelectionRange(null);
    setToolbarPosition(null);
    setSelectedVerseId((prev) => (prev === verseId ? null : verseId));
  }, []);

  const handleHighlight = useCallback(async (verseId: number, color: string) => {
    try {
      // Remove existing highlight at the same range before adding new color
      const existing = highlights.get(verseId) || [];
      const isWholeVerse = !selectionRange;
      const overlapping = existing.find((h) =>
        isWholeVerse
          ? h.start_offset == null // existing whole-verse highlight
          : h.start_offset === selectionRange?.start && h.end_offset === selectionRange?.end
      );
      if (overlapping) {
        await removeHighlight(overlapping.id);
      }

      const result = await addHighlight(
        verseId,
        color,
        selectionRange?.start,
        selectionRange?.end,
        selectionRange?.text,
      );
      setHighlights((prev) => {
        const next = new Map(prev);
        let list = next.get(verseId) || [];
        // Remove the old one if it was replaced
        if (overlapping) {
          list = list.filter((h) => h.id !== overlapping.id);
        }
        next.set(verseId, [...list, result]);
        return next;
      });
      showToast('Highlight saved', 'success');
    } catch {
      showToast('Failed to save. Please try again.', 'error');
    }
    setSelectedVerseId(null);
    setSelectionRange(null);
    setToolbarPosition(null);
    window.getSelection()?.removeAllRanges();
  }, [selectionRange, highlights]);

  const handleRemoveHighlight = useCallback(async (verseId: number) => {
    const verseHls = highlights.get(verseId);
    if (!verseHls || verseHls.length === 0) return;

    // If there's a selection range active, try to find a matching sub-verse highlight to remove
    // Otherwise remove the most recent highlight (last in array)
    let hlToRemove: Highlight | undefined;
    if (selectionRange) {
      hlToRemove = verseHls.find(
        (h) => h.start_offset === selectionRange.start && h.end_offset === selectionRange.end
      );
    }
    if (!hlToRemove) {
      // Remove the last-added highlight for this verse
      hlToRemove = verseHls[verseHls.length - 1];
    }
    if (!hlToRemove) return;

    try {
      await removeHighlight(hlToRemove.id);
      setHighlights((prev) => {
        const next = new Map(prev);
        const existing = next.get(verseId) || [];
        const filtered = existing.filter((h) => h.id !== hlToRemove!.id);
        if (filtered.length === 0) {
          next.delete(verseId);
        } else {
          next.set(verseId, filtered);
        }
        return next;
      });
      showToast('Highlight removed', 'info');
    } catch {
      showToast('Failed to save. Please try again.', 'error');
    }
    setSelectedVerseId(null);
    setSelectionRange(null);
    setToolbarPosition(null);
    window.getSelection()?.removeAllRanges();
  }, [highlights, selectionRange]);

  const handleToggleNote = useCallback((verseId: number) => {
    setEditingNoteVerseId((prev) => (prev === verseId ? null : verseId));
    setSelectedVerseId(null);
    setSelectionRange(null);
    setToolbarPosition(null);
  }, []);

  const handleSaveNote = useCallback(async (verseId: number, text: string, noteId: number | null) => {
    try {
      if (noteId) {
        await updateNote(noteId, text);
        setNotes((prev) => {
          const next = new Map(prev);
          const existing = prev.get(verseId);
          if (existing) next.set(verseId, { ...existing, text, updated_at: Date.now() / 1000 });
          return next;
        });
      } else {
        const result = await addNote(verseId, text);
        setNotes((prev) => {
          const next = new Map(prev);
          next.set(verseId, result);
          return next;
        });
      }
      showToast(noteId ? 'Note updated' : 'Note saved', 'success');
    } catch {
      showToast('Failed to save. Please try again.', 'error');
    }
    setEditingNoteVerseId(null);
  }, []);

  const handleDeleteNote = useCallback(async (noteId: number) => {
    try {
      await deleteNote(noteId);
      setNotes((prev) => {
        const next = new Map(prev);
        for (const [vid, n] of next) {
          if (n.id === noteId) { next.delete(vid); break; }
        }
        return next;
      });
      showToast('Note deleted', 'info');
    } catch {
      showToast('Failed to save. Please try again.', 'error');
    }
    setEditingNoteVerseId(null);
  }, []);

  // Build a clipboard/share payload for a verse, honoring any sub-selection.
  const versePayload = useCallback((verseId: number): string | null => {
    const v = verses.find((x) => x.id === verseId);
    if (!v) return null;
    const body = selectionRange?.text?.trim() || v.text;
    const ref = (v.reference && v.reference.trim())
      || `${bookTitle} ${v.chapter_number ?? chapterNumber ?? ''}:${v.verse_number ?? ''}`.trim();
    return `${body} — ${ref}`;
  }, [verses, selectionRange, bookTitle, chapterNumber]);

  const closeToolbar = useCallback(() => {
    setSelectedVerseId(null);
    setSelectionRange(null);
    setToolbarPosition(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  const handleCopyVerse = useCallback(async (verseId: number) => {
    const payload = versePayload(verseId);
    if (!payload) return;
    try {
      await navigator.clipboard.writeText(payload);
      showToast(selectionRange ? 'Selection copied' : 'Verse copied', 'success');
    } catch {
      showToast('Could not copy to clipboard', 'error');
    }
    closeToolbar();
  }, [versePayload, selectionRange, closeToolbar]);

  const handleShareVerse = useCallback(async (verseId: number) => {
    const payload = versePayload(verseId);
    if (!payload) return;
    try {
      // Real share sheet where the platform supports it; clipboard fallback otherwise.
      const nav = navigator as Navigator & { share?: (d: { text: string }) => Promise<void> };
      if (typeof nav.share === 'function') {
        await nav.share({ text: payload });
      } else {
        await navigator.clipboard.writeText(payload);
        showToast('Copied — ready to share', 'success');
      }
    } catch {
      /* user cancelled the share sheet, or it failed — no toast needed */
    }
    closeToolbar();
  }, [versePayload, closeToolbar]);

  const headerText = chapterNumber ? `${bookTitle} ${chapterNumber}` : bookTitle;

  return (
    <div className="verse-display">
      {/* Breadcrumb + Read Aloud */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <nav className="verse-breadcrumb">
          {volumeTitle && (
            <>
              <button className="breadcrumb-link" onClick={onVolumeClick}>
                {volumeTitle}
              </button>
              <span className="breadcrumb-sep">&rsaquo;</span>
            </>
          )}
          {bookTitle && (
            <>
              <button className="breadcrumb-link" onClick={onBookClick}>
                {bookTitle}
              </button>
              {chapterNumber && (
                <>
                  <span className="breadcrumb-sep">&rsaquo;</span>
                  <span className="breadcrumb-current">Chapter {chapterNumber}</span>
                </>
              )}
            </>
          )}
        </nav>
        {verses.length > 0 && chapterNumber && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ReadAloudControls verses={verses} bookTitle={bookTitle} chapterNumber={chapterNumber} />
            <div style={{ position: 'relative' }}>
              <select
                className="translate-select"
                value={activeLanguage || ''}
                onChange={(e) => {
                  // Empty value = "English" = clear any active translation,
                  // rather than round-tripping a doomed translate-to-English call.
                  if (!e.target.value) {
                    setTranslations(new Map());
                    setActiveLanguage(null);
                    return;
                  }
                  void handleTranslate(e.target.value);
                }}
                disabled={translating}
              >
                <option value="">English</option>
                {LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>{lang}</option>
                ))}
              </select>
              {translating && <span className="translate-loading">Translating...</span>}
            </div>
          </div>
        )}
      </div>

      {/* Header */}
      <h2 className="verse-header">{headerText}</h2>

      {/* Ornamental Divider */}
      <div className="ornamental-divider">
        <GoldDivider size={200} />
      </div>

      {/* Verses */}
      <div className="verse-body">
        {verses.map((v) => {
          const verseHighlights = highlights.get(v.id) || [];
          const note = notes.get(v.id);
          const isSelected = selectedVerseId === v.id;
          const isEditingNote = editingNoteVerseId === v.id;
          // For toolbar: show the most recent highlight color
          const latestHl = verseHighlights.length > 0 ? verseHighlights[verseHighlights.length - 1] : null;

          return (
            <div key={v.id} style={{ position: 'relative' }}>
              <p
                data-verse-id={v.id}
                data-verse-number={v.verse_number ?? undefined}
                data-verse-text={v.text}
                className={`verse-line${readingVerseId === v.id ? ' verse-reading-current' : ''}`}
                onClick={() => handleVerseClick(v.id)}
                onMouseUp={handleMouseUp}
                style={{ cursor: 'text', borderRadius: 4, padding: '2px 4px', margin: '0 -4px 10px' }}
              >
                {v.verse_number != null && (
                  <sup className="verse-number">{v.verse_number}</sup>
                )}
                {verseHighlights.length > 0
                  ? renderHighlightedText(v.text, verseHighlights)
                  : v.text
                }
                {note && !isEditingNote && (
                  <span
                    style={{ marginLeft: 6, color: 'var(--accent)', fontSize: 14, cursor: 'pointer' }}
                    onClick={(e) => { e.stopPropagation(); handleToggleNote(v.id); }}
                    title="View note"
                  >
                    &#9998;
                  </span>
                )}
              </p>

              {/* Translated text */}
              {activeLanguage && translations.get(v.id) && (
                <p className="verse-translation">
                  <span className="verse-translation-lang">{activeLanguage}:</span>{' '}
                  {translations.get(v.id)}
                </p>
              )}

              {/* Floating toolbar */}
              {isSelected && (
                <div
                  style={
                    toolbarPosition
                      ? { position: 'fixed', top: toolbarPosition.top, left: toolbarPosition.left, zIndex: 50 }
                      : { position: 'absolute', top: -44, left: 0, zIndex: 50 }
                  }
                >
                  <VerseToolbar
                    verseId={v.id}
                    currentHighlightColor={latestHl?.color ?? null}
                    hasNote={!!note}
                    onHighlight={handleHighlight}
                    onRemoveHighlight={handleRemoveHighlight}
                    onToggleNote={handleToggleNote}
                    onCopy={handleCopyVerse}
                    onShare={handleShareVerse}
                    onClose={closeToolbar}
                  />
                </div>
              )}

              {/* Note editor */}
              {isEditingNote && (
                <NoteEditor
                  verseId={v.id}
                  initialText={note?.text ?? ''}
                  noteId={note?.id ?? null}
                  onSave={handleSaveNote}
                  onDelete={handleDeleteNote}
                  onCancel={() => setEditingNoteVerseId(null)}
                />
              )}
            </div>
          );
        })}
        {/* Chapter Navigation */}
        {chapterNumber && numChapters && onChapterChange && (
          <div className="chapter-nav">
            {chapterNumber <= 1 && onPrevBook ? (
              <button
                className="chapter-nav-btn"
                onClick={onPrevBook}
              >
                &larr; Prev Book
              </button>
            ) : (
              <button
                className="chapter-nav-btn"
                disabled={chapterNumber <= 1}
                onClick={() => onChapterChange(chapterNumber - 1)}
              >
                &larr; Previous Chapter
              </button>
            )}
            <span className="chapter-nav-info">
              Chapter {chapterNumber} of {numChapters}
            </span>
            {chapterNumber >= numChapters && onNextBook ? (
              <button
                className="chapter-nav-btn"
                onClick={onNextBook}
              >
                Next Book &rarr;
              </button>
            ) : (
              <button
                className="chapter-nav-btn"
                disabled={chapterNumber >= numChapters}
                onClick={() => onChapterChange(chapterNumber + 1)}
              >
                Next Chapter &rarr;
              </button>
            )}
          </div>
        )}
      </div>

      {/* Related Talks */}
      {bookTitle && chapterNumber && (
        <RelatedContent bookTitle={bookTitle} chapterNumber={chapterNumber} />
      )}
    </div>
  );
}
