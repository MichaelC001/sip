/**
 * [INPUT]: BookReaderInspector from ../src/components/BookReaderInspector, sipApi, appStore.highlights, and bookStore.bookNotes
 * [OUTPUT]: Isolated macOS UI harness rendering BookReaderInspector notes tab with an editable highlight and capturing saved note payloads
 * [POS]: Fixture opened by tests/BookNoteMarkdown.test.tsx to verify multi-line Markdown editing and rendering
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { highlights } from "../src/store/appStore";
import { BookReaderInspector } from "../src/components/BookReaderInspector";
import type { BookItem, HighlightItem } from "../src/types";

const SAMPLE_BOOK: BookItem = {
  id: "book-md-1",
  filePath: "/tmp/sample.epub",
  fileName: "sample.epub",
  format: "epub",
  fileSize: 1024,
  fileHash: "hash-md-1",
  title: "中国历代政治得失",
  author: "钱穆",
  language: "zh",
  coverPath: null,
  status: "reading",
  progressFraction: 0.1,
  lastCfi: "",
  lastPage: 1,
  totalPages: 180,
  currentChapter: "自序",
  readingSeconds: 60,
  isStarter: false,
  linkedOnly: false,
  sourceTag: "local",
  addedAt: 0,
  lastReadAt: 0,
  highlightCount: 1,
  tags: "",
};

const INITIAL_HIGHLIGHT: HighlightItem = {
  id: "hl-book-1",
  sourceKind: "book",
  sourceId: "book-md-1",
  sourceTitle: "中国历代政治得失",
  sourceAuthor: "钱穆",
  sourceUrl: "sip://book/book-md-1?cfi=epubcfi(/6/4)&page=12",
  quoteOrig: "各地区既互通有无，以后就可以分工合作。",
  quoteZh: "",
  note: "原始批注",
  color: "amber",
  timeLabel: "自序",
  tags: [],
  createdAt: 1,
  timestampSec: null,
  positionOrder: 1,
  anchorJson: undefined,
};

const lastSavedNote = signal<string>("");

sipApi.updateHighlightNote = async (_id: string, note: string) => {
  lastSavedNote.set(note);
  return { ok: true };
};
sipApi.listHighlights = async () => ({ highlights: highlights() });

highlights.set([INITIAL_HIGHLIGHT]);

mount(() => (
  <Window id="main" title="本书笔记多行测试" defaultSize={{ width: 520, height: 700 }}>
    <View class="flex-1 bg-background p-3 gap-2">
      <View class="flex-1 flex-row min-h-0">
        <BookReaderInspector
          book={() => SAMPLE_BOOK}
          tab={() => "notes"}
          onTabChange={() => {}}
          width={() => 420}
          toc={() => []}
          bookmarks={() => []}
          chats={() => []}
          initialDraft={() => ""}
          currentCfi={() => ""}
          currentPage={() => 1}
          currentFraction={() => 0}
          currentChapter={() => "自序"}
          aiContext={() => null}
          onDetachAiContext={() => {}}
          searchHits={() => []}
          searchBusy={() => false}
          onRunSearch={() => {}}
          onJumpTo={() => {}}
          onBookmarksChanged={() => {}}
          onChatsChanged={() => {}}
          onRequestVideoChapter={async () => ""}
          onRequestChapterText={async () => ""}
        />
      </View>
      <Text testID="saved-note-json">{`SAVED:${JSON.stringify(lastSavedNote())}`}</Text>
    </View>
  </Window>
));
