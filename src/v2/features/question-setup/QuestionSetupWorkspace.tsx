import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  MousePointer2,
  Plus,
  RotateCcw,
  ScanSearch,
  Trash2,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPluginRegistration } from "@embedpdf/core";
import { EmbedPDF } from "@embedpdf/core/react";
import { usePdfiumEngine } from "@embedpdf/engines/react";
import { ConsoleLogger } from "@embedpdf/models";
import {
  DocumentContent,
  DocumentManagerPluginPackage,
} from "@embedpdf/plugin-document-manager/react";
import {
  RenderPluginPackage,
  useRenderCapability,
} from "@embedpdf/plugin-render/react";
import type {
  ApiQuestionBlocks,
  ApiQuestionSelectionPreview,
  ApiQuestionSetupOperation,
} from "../../api/client";
import { getQuestionBlocks, previewQuestionSelection } from "../../api/client";
import type {
  Assignment,
  QuestionRegion,
  QuestionSetup,
} from "../../domain/contracts";
import { Button } from "../../ui/Button";
import { PDFIUM_WASM_URL } from "../../document/viewerConfig";
import type { WorksheetPreview } from "./readPreview";
import styles from "./question-setup.module.css";

const logger = new ConsoleLogger();

type SelectionIntent =
  { kind: "add" } | { kind: "replace"; questionId: string };

type DragBox = {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
};

type QuestionSetupWorkspaceProps = {
  assignment: Assignment;
  setup: QuestionSetup;
  preview?: WorksheetPreview;
  editing: boolean;
  errorMessage?: string;
  onEnterEdit: () => void;
  onCancelEdit: () => void;
  onMutate: (operation: ApiQuestionSetupOperation) => Promise<void>;
  onAccept: () => Promise<void>;
  onError: (error: unknown) => void;
};

type CheckingProps = { checking: React.ReactNode; preview: WorksheetPreview };

const percent = (value: number, total: number) => `${(value / total) * 100}%`;

function createPagePlugins(source: string | WorksheetPreview) {
  const documentId =
    typeof source === "string"
      ? `question-setup-${source}`
      : "question-setup-preview";
  return {
    documentId,
    plugins: [
      createPluginRegistration(DocumentManagerPluginPackage, {
        initialDocuments: [
          {
            ...(typeof source === "string"
              ? {
                  url: source,
                  mode: "range-request" as const,
                  requestOptions: { credentials: "same-origin" as const },
                }
              : { buffer: source.bytes.slice(0) }),
            documentId,
            name: "Worksheet.pdf",
            permissions: {
              overrides: {
                print: false,
                modifyContents: false,
                modifyAnnotations: false,
                fillForms: false,
                assembleDocument: false,
              },
            },
          },
        ],
      }),
      createPluginRegistration(RenderPluginPackage, {
        withAnnotations: false,
        withForms: false,
        defaultImageType: "image/png",
      }),
    ],
  };
}

function PageImage({
  documentId,
  pageIndex,
  widthMpt,
  heightMpt,
}: {
  documentId: string;
  pageIndex: number;
  widthMpt: number;
  heightMpt: number;
}) {
  const { provides } = useRenderCapability();
  const [imageUrl, setImageUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!provides) return;
    let active = true;
    let ownedUrl: string | undefined;
    const task = provides.forDocument(documentId).renderPageRect({
      pageIndex,
      rect: {
        origin: { x: 0, y: 0 },
        size: { width: widthMpt / 1_000, height: heightMpt / 1_000 },
      },
      options: {
        // Bound the preflight raster even before server page validation.
        scaleFactor: Math.min(1.35, 1_200_000 / Math.max(widthMpt, heightMpt)),
        dpr: Math.min(window.devicePixelRatio || 1, 2),
        imageType: "image/png",
        withAnnotations: false,
        withForms: false,
      },
    });
    void task.toPromise().then(
      (blob) => {
        const nextUrl = URL.createObjectURL(blob);
        if (!active) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        ownedUrl = nextUrl;
        setImageUrl(nextUrl);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
      if (ownedUrl) URL.revokeObjectURL(ownedUrl);
    };
  }, [documentId, heightMpt, pageIndex, provides, widthMpt]);

  if (failed) {
    return (
      <div className={styles.documentState} role="alert">
        The worksheet page could not be rendered. You can still select its text
        from the list below.
      </div>
    );
  }
  if (!imageUrl) {
    return (
      <div className={styles.documentState} role="status">
        Rendering worksheet page…
      </div>
    );
  }
  return (
    <img className={styles.pageImage} src={imageUrl} alt="" draggable={false} />
  );
}

function PageRuntime({
  source,
  pageNumber,
  page,
  onPageChange,
  children,
}: {
  source: string | WorksheetPreview;
  pageNumber: number;
  page?: QuestionSetup["pages"][number];
  onPageChange?: (page: number) => void;
  children?: React.ReactNode;
}) {
  const { documentId, plugins } = useMemo(
    () => createPagePlugins(source),
    [source],
  );
  const { engine, isLoading, error } = usePdfiumEngine({
    wasmUrl: PDFIUM_WASM_URL,
    worker: true,
    fontFallback: null,
    logger,
  });

  if (isLoading) {
    return <div className={styles.documentState}>Opening the worksheet…</div>;
  }
  if (error || !engine) {
    return (
      <div className={styles.documentState} role="alert">
        The visual preview is unavailable. Use the page text list below.
      </div>
    );
  }

  return (
    <EmbedPDF
      engine={engine}
      plugins={plugins}
      config={{
        logger,
        permissions: {
          overrides: {
            print: false,
            modifyContents: false,
            modifyAnnotations: false,
            fillForms: false,
            assembleDocument: false,
          },
        },
      }}
    >
      {({ activeDocumentId }) => (
        <DocumentContent documentId={activeDocumentId}>
          {({
            documentState,
            isLoading: loadingDocument,
            isError,
            isLoaded,
          }) => {
            const pdf = documentState?.document;
            const size = pdf?.pages[pageNumber - 1]?.size;
            const widthMpt =
              page?.widthMpt ?? Math.round((size?.width ?? 0) * 1000);
            const heightMpt =
              page?.heightMpt ?? Math.round((size?.height ?? 0) * 1000);
            return isError ? (
              <div className={styles.documentState} role="alert">
                The visual preview is unavailable.
              </div>
            ) : loadingDocument ||
              !isLoaded ||
              !activeDocumentId ||
              !widthMpt ||
              !heightMpt ? (
              <div className={styles.documentState}>Loading the worksheet…</div>
            ) : (
              <>
                {onPageChange && pdf && pdf.pageCount > 1 ? (
                  <PageControls
                    pageNumber={pageNumber}
                    count={pdf.pageCount}
                    onChange={onPageChange}
                  />
                ) : null}
                <div
                  className={styles.pageStack}
                  style={{ aspectRatio: `${widthMpt} / ${heightMpt}` }}
                >
                  <PageImage
                    key={`${documentId}:${pageNumber}`}
                    documentId={documentId}
                    pageIndex={pageNumber - 1}
                    widthMpt={widthMpt}
                    heightMpt={heightMpt}
                  />
                  {children}
                </div>
              </>
            );
          }}
        </DocumentContent>
      )}
    </EmbedPDF>
  );
}

function intersectionRatio(region: QuestionRegion, selection: QuestionRegion) {
  const left = Math.max(region.xMpt, selection.xMpt);
  const top = Math.max(region.yMpt, selection.yMpt);
  const right = Math.min(
    region.xMpt + region.widthMpt,
    selection.xMpt + selection.widthMpt,
  );
  const bottom = Math.min(
    region.yMpt + region.heightMpt,
    selection.yMpt + selection.heightMpt,
  );
  if (right <= left || bottom <= top) return 0;
  return (
    ((right - left) * (bottom - top)) / (region.widthMpt * region.heightMpt)
  );
}

function PageControls({
  pageNumber,
  count,
  onChange,
}: {
  pageNumber: number;
  count: number;
  onChange: (page: number) => void;
}) {
  return (
    <div className={styles.pageControls} aria-label="Worksheet page controls">
      <Button
        color="tertiary"
        size="sm"
        iconLeading={ArrowLeft}
        aria-label="Previous worksheet page"
        isDisabled={pageNumber <= 1}
        onPress={() => onChange(pageNumber - 1)}
      />
      <span>
        Page {pageNumber} of {count}
      </span>
      <Button
        color="tertiary"
        size="sm"
        iconLeading={ArrowRight}
        aria-label="Next worksheet page"
        isDisabled={pageNumber >= count}
        onPress={() => onChange(pageNumber + 1)}
      />
    </div>
  );
}

export function QuestionSetupWorkspace(
  props: QuestionSetupWorkspaceProps | CheckingProps,
) {
  const review = "checking" in props ? undefined : props;
  const questions = review?.setup.questions;
  const [selectedQuestionId, setSelectedQuestionId] = useState(
    questions?.[0]?.id ?? "",
  );
  const effectiveSelectedQuestionId = questions?.some(
    (question) => question.id === selectedQuestionId,
  )
    ? selectedQuestionId
    : (questions?.[0]?.id ?? "");
  const selectedQuestion = questions?.find(
    (question) => question.id === effectiveSelectedQuestionId,
  );
  const [chosenPage, setPageNumber] = useState<number>();
  const pageNumber = chosenPage ?? selectedQuestion?.pageNumber ?? 1;
  const [selectionIntent, setSelectionIntent] = useState<SelectionIntent>();
  const [selectedBlockIds, setSelectedBlockIds] = useState<readonly string[]>(
    [],
  );
  const [blocksByPage, setBlocksByPage] = useState<
    Readonly<Record<number, ApiQuestionBlocks>>
  >({});
  const [preview, setPreview] = useState<ApiQuestionSelectionPreview>();
  const previewRequest = useRef<AbortController | null>(null);
  const [drag, setDrag] = useState<DragBox>();
  const [pendingRemoveId, setPendingRemoveId] = useState<string>();
  const [pending, setPending] = useState(false);
  const liveRef = useRef<HTMLDivElement>(null);
  const dragMovedRef = useRef(false);
  const editingId = review?.editing ? review.assignment.id : undefined;
  const version = review?.setup.version;
  const handleError = review?.onError;
  const cached = blocksByPage[pageNumber];
  const currentPage =
    cached?.version === version &&
    cached?.source_url === review?.setup.sourceUrl
      ? cached
      : undefined;
  const pageBlocks = currentPage?.blocks ?? [];

  useLayoutEffect(
    () => () => previewRequest.current?.abort(),
    [editingId, version],
  );

  useEffect(() => {
    if (!editingId || currentPage) return;
    const controller = new AbortController();
    void getQuestionBlocks(editingId, pageNumber, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        if (
          response.version !== version ||
          response.page_number !== pageNumber ||
          response.source_url !== review?.setup.sourceUrl
        ) {
          throw new Error(
            "This worksheet changed. Reload before choosing text.",
          );
        }
        setBlocksByPage((current) => ({ ...current, [pageNumber]: response }));
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          handleError?.(error);
        }
      });
    return () => controller.abort();
  }, [
    editingId,
    currentPage,
    handleError,
    pageNumber,
    version,
    review?.setup.sourceUrl,
  ]);

  useEffect(() => {
    if (selectionIntent) liveRef.current?.focus({ preventScroll: true });
  }, [selectionIntent]);

  // The same keyed page stays mounted when the verified question overlay arrives.
  if ("checking" in props) {
    return (
      <section className="v2-checking-layout">
        {props.checking}
        <div
          className={styles.checkingPreview}
          role="region"
          aria-label="Worksheet preview while checking"
        >
          <div className={styles.documentHeader}>
            <div>
              <strong>Your worksheet</strong>
              <span>Read-only preview while Claros checks it</span>
            </div>
          </div>
          <div key="page" className={styles.pageFrame}>
            <PageRuntime
              key={props.preview.sha256}
              source={props.preview}
              pageNumber={pageNumber}
              onPageChange={setPageNumber}
            />
          </div>
        </div>
      </section>
    );
  }
  const {
    assignment,
    setup,
    editing,
    errorMessage,
    onEnterEdit,
    onCancelEdit,
    onMutate,
    onAccept,
    onError,
  } = props;
  const page =
    setup.pages.find((item) => item.pageNumber === pageNumber) ??
    setup.pages[0];

  const clearPreview = () => {
    if (previewRequest.current) {
      previewRequest.current.abort();
      previewRequest.current = null;
      setPending(false);
    }
    setPreview(undefined);
  };

  const clearSelection = () => {
    clearPreview();
    setSelectedBlockIds([]);
    setDrag(undefined);
    dragMovedRef.current = false;
  };

  const changePage = (next: number) => {
    clearSelection();
    setPageNumber(next);
  };

  const chooseQuestion = (questionId: string) => {
    const question = setup.questions.find((item) => item.id === questionId);
    setSelectedQuestionId(questionId);
    if (question) changePage(question.pageNumber);
    if (
      selectionIntent?.kind === "replace" &&
      selectionIntent.questionId !== questionId
    )
      setSelectionIntent(undefined);
    setPendingRemoveId(undefined);
  };

  const beginSelection = (intent: SelectionIntent) => {
    clearSelection();
    setSelectionIntent(intent);
    if (intent.kind === "replace") {
      const question = setup.questions.find(
        (item) => item.id === intent.questionId,
      );
      if (question) {
        setSelectedQuestionId(question.id);
        setPageNumber(question.pageNumber);
      }
    }
  };

  const cancelSelection = () => {
    setSelectionIntent(undefined);
    clearSelection();
  };

  const toggleBlock = (blockId: string) => {
    clearPreview();
    setSelectedBlockIds((current) =>
      current.includes(blockId)
        ? current.filter((item) => item !== blockId)
        : pageBlocks
            .filter(
              (block) =>
                block.block_id === blockId || current.includes(block.block_id),
            )
            .sort((left, right) => left.reading_order - right.reading_order)
            .map((block) => block.block_id),
    );
  };

  const showSelectionPreview = async () => {
    if (!selectionIntent || selectedBlockIds.length === 0) return;
    const controller = new AbortController();
    previewRequest.current = controller;
    setPending(true);
    try {
      const result = await previewQuestionSelection(
        assignment.id,
        {
          assignment_version: setup.version,
          page_number: pageNumber,
          block_ids: [...selectedBlockIds],
          question_id:
            selectionIntent.kind === "replace"
              ? selectionIntent.questionId
              : null,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (
        result.page_number !== pageNumber ||
        result.version !== setup.version ||
        result.block_ids.length !== selectedBlockIds.length ||
        result.block_ids.some((id, index) => id !== selectedBlockIds[index])
      )
        throw new Error(
          "The selected text changed. Check your selection again.",
        );
      setPreview(result);
    } catch (error) {
      if (!controller.signal.aborted) onError(error);
    } finally {
      if (previewRequest.current === controller) {
        previewRequest.current = null;
        setPending(false);
      }
    }
  };

  const saveSelection = async () => {
    if (
      !selectionIntent ||
      !preview ||
      preview.page_number !== pageNumber ||
      preview.version !== setup.version
    )
      return;
    setPending(true);
    try {
      await onMutate(
        selectionIntent.kind === "add"
          ? {
              kind: "add",
              page_number: pageNumber,
              block_ids: [...preview.block_ids],
            }
          : {
              kind: "replace",
              question_id: selectionIntent.questionId,
              page_number: pageNumber,
              block_ids: [...preview.block_ids],
            },
      );
      cancelSelection();
    } catch (error) {
      onError(error);
    } finally {
      setPending(false);
    }
  };

  const runMutation = async (operation: ApiQuestionSetupOperation) => {
    cancelSelection();
    setPending(true);
    try {
      await onMutate(operation);
    } catch (error) {
      onError(error);
    } finally {
      setPending(false);
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!selectionIntent || !page) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX - bounds.left, 0), bounds.width);
    const y = Math.min(Math.max(event.clientY - bounds.top, 0), bounds.height);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragMovedRef.current = false;
    setDrag({ startX: x, startY: y, currentX: x, currentY: y });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (
      Math.abs(event.clientX - bounds.left - drag.startX) > 4 ||
      Math.abs(event.clientY - bounds.top - drag.startY) > 4
    ) {
      dragMovedRef.current = true;
    }
    setDrag((current) =>
      current
        ? {
            ...current,
            currentX: Math.min(
              Math.max(event.clientX - bounds.left, 0),
              bounds.width,
            ),
            currentY: Math.min(
              Math.max(event.clientY - bounds.top, 0),
              bounds.height,
            ),
          }
        : undefined,
    );
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag || !page) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const left = Math.min(drag.startX, drag.currentX);
    const top = Math.min(drag.startY, drag.currentY);
    const width = Math.abs(drag.currentX - drag.startX);
    const height = Math.abs(drag.currentY - drag.startY);
    if (!dragMovedRef.current || width < 4 || height < 4) {
      setDrag(undefined);
      return;
    }
    const canonicalSelection = {
      xMpt: (left / bounds.width) * page.widthMpt,
      yMpt: (top / bounds.height) * page.heightMpt,
      widthMpt: (width / bounds.width) * page.widthMpt,
      heightMpt: (height / bounds.height) * page.heightMpt,
    };
    const selected = pageBlocks
      .filter((block) => {
        const region = {
          xMpt: block.region.x_mpt,
          yMpt: block.region.y_mpt,
          widthMpt: block.region.width_mpt,
          heightMpt: block.region.height_mpt,
        };
        const centerX = region.xMpt + region.widthMpt / 2;
        const centerY = region.yMpt + region.heightMpt / 2;
        const centerInside =
          centerX >= canonicalSelection.xMpt &&
          centerX <= canonicalSelection.xMpt + canonicalSelection.widthMpt &&
          centerY >= canonicalSelection.yMpt &&
          centerY <= canonicalSelection.yMpt + canonicalSelection.heightMpt;
        return (
          centerInside || intersectionRatio(region, canonicalSelection) >= 0.35
        );
      })
      .sort((left, right) => left.reading_order - right.reading_order)
      .map((block) => block.block_id);
    setSelectedBlockIds(selected);
    clearPreview();
    setDrag(undefined);
  };

  const highlighted = setup.questions.filter(
    (question) => question.pageNumber === pageNumber,
  );

  return (
    <section
      className={styles.workspace}
      aria-labelledby="question-setup-title"
    >
      <div className={styles.taskPane}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>
            {editing ? "Fix questions" : "One quick check"}
          </p>
          <h1 id="question-setup-title">
            {editing
              ? "Make the question list match."
              : "Check your questions."}
          </h1>
          <p>
            {editing
              ? "Choose the worksheet text that belongs to each question. Claros will use the exact text you confirm."
              : `We found ${setup.questions.length} ${setup.questions.length === 1 ? "question" : "questions"}. Make sure nothing is missing before you start.`}
          </p>
        </header>

        {errorMessage ? (
          <div className={styles.error} role="alert">
            {errorMessage}
          </div>
        ) : null}

        <ol className={styles.questionList} aria-label="Detected questions">
          {setup.questions.map((question, index) => (
            <li
              key={question.id}
              className={
                question.id === effectiveSelectedQuestionId
                  ? styles.questionItemSelected
                  : styles.questionItem
              }
            >
              <button
                type="button"
                className={styles.questionSelect}
                aria-current={
                  question.id === effectiveSelectedQuestionId
                    ? "true"
                    : undefined
                }
                onClick={() => chooseQuestion(question.id)}
              >
                <span className={styles.questionNumber}>{question.index}</span>
                <span>
                  <strong>{question.prompt}</strong>
                  <small>
                    Page {question.pageNumber}
                    {question.placement === "appendix" ? " · answer page" : ""}
                  </small>
                </span>
              </button>
              {editing ? (
                <div className={styles.questionActions}>
                  <Button
                    color="link-color"
                    size="sm"
                    iconLeading={ScanSearch}
                    onPress={() =>
                      beginSelection({
                        kind: "replace",
                        questionId: question.id,
                      })
                    }
                  >
                    Fix selection
                  </Button>
                  <Button
                    color="tertiary"
                    size="sm"
                    iconLeading={ArrowUp}
                    aria-label={`Move question ${question.index} up`}
                    isDisabled={index === 0 || pending}
                    onPress={() => {
                      const ids = setup.questions.map((item) => item.id);
                      [ids[index - 1], ids[index]] = [
                        ids[index],
                        ids[index - 1],
                      ];
                      void runMutation({
                        kind: "reorder",
                        ordered_question_ids: ids,
                      });
                    }}
                  />
                  <Button
                    color="tertiary"
                    size="sm"
                    iconLeading={ArrowDown}
                    aria-label={`Move question ${question.index} down`}
                    isDisabled={index === setup.questions.length - 1 || pending}
                    onPress={() => {
                      const ids = setup.questions.map((item) => item.id);
                      [ids[index], ids[index + 1]] = [
                        ids[index + 1],
                        ids[index],
                      ];
                      void runMutation({
                        kind: "reorder",
                        ordered_question_ids: ids,
                      });
                    }}
                  />
                  {pendingRemoveId === question.id ? (
                    <span
                      className={styles.removeConfirm}
                      role="group"
                      aria-label="Confirm removal"
                    >
                      <span>Remove it?</span>
                      <Button
                        color="link-gray"
                        size="sm"
                        onPress={() => setPendingRemoveId(undefined)}
                      >
                        Cancel
                      </Button>
                      <Button
                        color="link-destructive"
                        size="sm"
                        onPress={() => {
                          setPendingRemoveId(undefined);
                          void runMutation({
                            kind: "remove",
                            question_id: question.id,
                          });
                        }}
                      >
                        Remove
                      </Button>
                    </span>
                  ) : (
                    <Button
                      color="link-destructive"
                      size="sm"
                      iconLeading={Trash2}
                      aria-label={`Remove question ${question.index}`}
                      onPress={() => setPendingRemoveId(question.id)}
                    />
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ol>

        {editing ? (
          <div className={styles.editTools}>
            <Button
              color="secondary"
              iconLeading={Plus}
              onPress={() => beginSelection({ kind: "add" })}
            >
              Add missed question
            </Button>
            {setup.provenance === "student_corrected" ? (
              <Button
                color="link-gray"
                iconLeading={RotateCcw}
                isDisabled={pending}
                onPress={() => void runMutation({ kind: "reset" })}
              >
                Reset to detected questions
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className={styles.footerActions}>
          {editing ? (
            <Button
              color="secondary"
              onPress={() => {
                cancelSelection();
                onCancelEdit();
              }}
            >
              Review changes
            </Button>
          ) : (
            <Button color="secondary" onPress={onEnterEdit}>
              Something looks wrong
            </Button>
          )}
          <Button
            iconTrailing={ArrowRight}
            isLoading={pending}
            showTextWhileLoading
            onPress={() => {
              setPending(true);
              void onAccept()
                .catch(onError)
                .finally(() => setPending(false));
            }}
          >
            Looks right. Start
          </Button>
        </div>
      </div>

      <div className={styles.documentPane}>
        <div className={styles.documentHeader}>
          <div>
            <strong>Worksheet</strong>
            <span>Original PDF · read only</span>
          </div>
          <PageControls
            pageNumber={pageNumber}
            count={setup.pages.length}
            onChange={changePage}
          />
        </div>

        {selectionIntent ? (
          <div className={styles.selectionInstructions}>
            <MousePointer2 aria-hidden="true" />
            <span>
              Drag over the question, tap its text, or use the checkboxes below.
            </span>
            <Button color="link-gray" size="sm" onPress={cancelSelection}>
              Cancel selection
            </Button>
          </div>
        ) : null}

        {page ? (
          <div key="page" className={styles.pageFrame}>
            <PageRuntime
              key={props.preview?.sha256 ?? setup.sourceUrl}
              source={props.preview ?? setup.sourceUrl}
              pageNumber={pageNumber}
              page={page}
            >
              <div
                className={
                  selectionIntent ? styles.overlaySelecting : styles.overlay
                }
                role="group"
                aria-label={
                  selectionIntent
                    ? "Select question text on worksheet"
                    : "Detected question highlights"
                }
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishDrag}
                onPointerCancel={() => setDrag(undefined)}
              >
                {!selectionIntent
                  ? highlighted.flatMap((question) =>
                      question.regions.map((region, regionIndex) => (
                        <button
                          key={`${question.id}-${regionIndex}`}
                          type="button"
                          className={
                            question.id === effectiveSelectedQuestionId
                              ? styles.highlightSelected
                              : styles.highlight
                          }
                          style={{
                            left: percent(region.xMpt, page.widthMpt),
                            top: percent(region.yMpt, page.heightMpt),
                            width: percent(region.widthMpt, page.widthMpt),
                            height: percent(region.heightMpt, page.heightMpt),
                          }}
                          aria-label={`Question ${question.index}: ${question.prompt}`}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={() => chooseQuestion(question.id)}
                        >
                          <span>Q{question.index}</span>
                        </button>
                      )),
                    )
                  : pageBlocks.map((block) => {
                      const selected = selectedBlockIds.includes(
                        block.block_id,
                      );
                      return (
                        <button
                          key={block.block_id}
                          type="button"
                          tabIndex={-1}
                          aria-hidden="true"
                          className={
                            selected ? styles.blockSelected : styles.block
                          }
                          style={{
                            left: percent(block.region.x_mpt, page.widthMpt),
                            top: percent(block.region.y_mpt, page.heightMpt),
                            width: percent(
                              block.region.width_mpt,
                              page.widthMpt,
                            ),
                            height: percent(
                              block.region.height_mpt,
                              page.heightMpt,
                            ),
                          }}
                          onClick={() => {
                            if (dragMovedRef.current) {
                              dragMovedRef.current = false;
                              return;
                            }
                            toggleBlock(block.block_id);
                          }}
                        />
                      );
                    })}
                {drag ? (
                  <span
                    className={styles.dragBox}
                    style={{
                      left: Math.min(drag.startX, drag.currentX),
                      top: Math.min(drag.startY, drag.currentY),
                      width: Math.abs(drag.currentX - drag.startX),
                      height: Math.abs(drag.currentY - drag.startY),
                    }}
                  />
                ) : null}
              </div>
            </PageRuntime>
          </div>
        ) : null}

        {selectionIntent ? (
          <div className={styles.blockChooser}>
            <div
              ref={liveRef}
              tabIndex={-1}
              role="group"
              aria-label="Question text selection instructions"
              className={styles.blockChooserHeader}
            >
              <strong>Select the text that belongs to this question</strong>
              <span>{selectedBlockIds.length} selected</span>
            </div>
            <div
              className={styles.blockList}
              role="group"
              aria-label="Worksheet text blocks"
            >
              {pageBlocks.map((block) => (
                <label key={block.block_id} className={styles.blockChoice}>
                  <input
                    type="checkbox"
                    checked={selectedBlockIds.includes(block.block_id)}
                    onChange={() => toggleBlock(block.block_id)}
                  />
                  <span>{block.exact_text}</span>
                </label>
              ))}
            </div>
            {preview ? (
              <div className={styles.exactPreview} role="status">
                <span>Selected question · Page {preview.page_number}</span>
                <strong>{preview.exact_prompt}</strong>
                <p>This exact worksheet text will be used.</p>
                <div>
                  <Button color="secondary" onPress={clearPreview}>
                    Change selection
                  </Button>
                  <Button
                    iconLeading={Check}
                    isLoading={pending}
                    onPress={() => void saveSelection()}
                  >
                    {selectionIntent.kind === "add"
                      ? "Add question"
                      : "Save question"}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                className={styles.previewButton}
                isDisabled={selectedBlockIds.length === 0}
                isLoading={pending}
                onPress={() => void showSelectionPreview()}
              >
                Check selected text
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
