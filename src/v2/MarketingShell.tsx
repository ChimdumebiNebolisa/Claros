import { ArrowRight, Menu, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Brand } from "./Brand";
import { cn } from "./ui/cn";

const steps = [
  {
    title: "Open a worksheet",
    copy: "Upload a PDF with selectable text or start with the sample.",
    artworkPosition: "left-0 origin-[16.667%_50%]",
  },
  {
    title: "Speak or type",
    copy: "Answer in your own words. If you get stuck, ask Claros for help with the question.",
    artworkPosition: "-left-full origin-center",
  },
  {
    title: "Review and download",
    copy: "Approve the exact wording, then download a new PDF with your answers.",
    artworkPosition: "-left-[200%] origin-[83.333%_50%]",
  },
] as const;

function PrimaryLink({ className }: { className?: string }) {
  return (
    <Link
      to="/app"
      className={cn(
        "group inline-flex min-h-12 items-center justify-center gap-2.5 rounded-[10px] bg-[var(--claros-blue)] px-5 text-[15px] font-semibold text-white outline-none transition-colors hover:bg-[var(--claros-blue-dark)] focus-visible:ring-2 focus-visible:ring-[var(--claros-blue)] focus-visible:ring-offset-2 motion-safe:active:translate-y-px",
        className,
      )}
    >
      Try Claros
      <ArrowRight
        className="size-4 motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:translate-x-0.5 motion-safe:group-focus-visible:translate-x-0.5"
        aria-hidden="true"
      />
    </Link>
  );
}

function MobileNavigation() {
  const navigatedToSection = useRef(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia("(min-width: 48rem)");
    const closeOnDesktop = () => {
      if (desktop.matches) setOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          className="inline-flex size-11 items-center justify-center rounded-lg border border-[var(--claros-line)] bg-white text-[var(--claros-ink)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--claros-blue)] md:hidden"
          aria-label="Open navigation"
        >
          <Menu className="size-5" aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[rgba(17,32,51,.28)] backdrop-blur-[2px]" />
        <Dialog.Content
          className="fixed inset-y-0 right-0 z-50 w-[min(88vw,360px)] overflow-y-auto border-l border-[var(--claros-line)] bg-white p-6 shadow-[-24px_0_70px_rgba(17,32,51,.14)] outline-none md:hidden"
          onCloseAutoFocus={(event) => {
            if (navigatedToSection.current) event.preventDefault();
            else if (window.matchMedia("(min-width: 48rem)").matches) {
              event.preventDefault();
              document
                .querySelector<HTMLAnchorElement>("header nav a")
                ?.focus();
            }
            navigatedToSection.current = false;
          }}
        >
          <div className="flex items-center justify-between">
            <Dialog.Title className="font-sans text-2xl font-semibold tracking-[-0.03em] text-[var(--claros-ink)]">
              Claros
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                className="inline-flex size-11 items-center justify-center rounded-lg text-[var(--claros-muted)] outline-none hover:bg-[var(--claros-soft)] focus-visible:ring-2 focus-visible:ring-[var(--claros-blue)]"
                aria-label="Close navigation"
              >
                <X className="size-5" aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            Find out how Claros works or open the app.
          </Dialog.Description>
          <nav className="mt-10 grid gap-2" aria-label="Mobile navigation">
            <Dialog.Close asChild>
              <Link
                className="rounded-lg px-3 py-3 text-lg font-medium text-[var(--claros-ink)] hover:bg-[var(--claros-soft)]"
                to="#how-it-works"
                onClick={() => {
                  navigatedToSection.current = true;
                }}
              >
                How it works
              </Link>
            </Dialog.Close>
            <Dialog.Close asChild>
              <Link
                className="rounded-lg px-3 py-3 text-lg font-medium text-[var(--claros-ink)] hover:bg-[var(--claros-soft)]"
                to="#accessibility"
                onClick={() => {
                  navigatedToSection.current = true;
                }}
              >
                Accessibility
              </Link>
            </Dialog.Close>
            <div className="mt-4">
              <PrimaryLink />
            </div>
          </nav>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function MarketingShell() {
  const { hash, key } = useLocation();
  useLayoutEffect(() => {
    const target = document.getElementById(hash.slice(1));
    if (!target) return;
    // After the route mounts and any mobile navigation dialog releases focus.
    const frame = window.requestAnimationFrame(() => {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start", behavior: "instant" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hash, key]);
  return (
    <div className="min-h-screen bg-white text-[var(--claros-ink)]">
      <header className="mx-auto w-[92%] max-w-[1280px] border-b border-[var(--claros-line)]">
        <div className="flex min-h-[clamp(4.25rem,3.5rem+1.5vw,5rem)] items-center justify-between sm:px-4 lg:px-7 [&_.claros-brand]:gap-3 [&_.claros-brand]:text-[22px] sm:[&_.claros-brand]:text-[clamp(1.375rem,1rem+0.7vw,1.625rem)] sm:[&_.claros-brand-mark]:size-[clamp(1.75rem,1.25rem+0.9vw,2rem)]">
          <Brand />
          <nav
            className="hidden items-center gap-8 md:flex lg:gap-12"
            aria-label="Primary navigation"
          >
            <a
              className="inline-flex min-h-11 items-center text-base font-medium transition-colors hover:text-[var(--claros-blue-dark)]"
              href="#how-it-works"
            >
              How it works
            </a>
            <a
              className="inline-flex min-h-11 items-center text-base font-medium transition-colors hover:text-[var(--claros-blue-dark)]"
              href="#accessibility"
            >
              Accessibility
            </a>
          </nav>
          <MobileNavigation />
        </div>
      </header>

      <main>
        <section className="text-center [--hero-gap:clamp(1.5rem,4.5svh,3rem)] pt-[var(--hero-gap)]">
          <div className="mx-auto w-[92%] max-w-[1280px]">
            <h1 className="m-0 font-sans text-[clamp(1.875rem,9.5vw,2.25rem)] font-bold leading-[1.08] tracking-[-0.045em] text-balance sm:text-[clamp(2.25rem,1.25rem+3vw,4.25rem)] lg:tracking-[-0.035em]">
              Finish worksheets{" "}
              <span className="block">in your own words.</span>
            </h1>
            <p className="mx-auto mt-[clamp(1rem,2.25svh,1.5rem)] max-w-[64ch] px-2 text-[clamp(1rem,0.875rem+0.4vw,1.25rem)] leading-[1.5] text-balance text-[var(--claros-muted)]">
              Speak or type your answers. Review the wording, then download a
              new PDF.
            </p>
            <PrimaryLink className="mt-[clamp(1.25rem,3svh,2rem)] min-w-40 sm:min-h-[clamp(3rem,2.5rem+1vw,3.5rem)] sm:min-w-[clamp(10rem,7rem+6vw,13rem)] sm:gap-4 sm:rounded-[14px] sm:text-lg lg:rounded-[18px] sm:[&_svg]:size-5" />
          </div>
          <div className="claros-paper-hero relative mx-auto mt-[var(--hero-gap)] aspect-[2.32/1] max-h-[184px] w-full overflow-hidden sm:aspect-[1440/412] sm:max-h-none">
            <img
              className="block h-full w-full object-cover"
              src="/images/claros-paper-hero.webp"
              srcSet="/images/claros-paper-hero-small.webp 720w, /images/claros-paper-hero.webp 1440w"
              sizes="(max-width: 639px) 150vw, (max-width: 1280px) 100vw, 1280px"
              width={1440}
              height={412}
              alt=""
              fetchPriority="high"
            />
            <img
              className="claros-hero-layer-far pointer-events-none absolute -bottom-[9%] -right-[16%] h-auto w-[85%] sm:w-[68%]"
              src="/images/claros-paper-layer-far.webp"
              width={1200}
              height={400}
              alt=""
              decoding="async"
              fetchPriority="low"
            />
            <img
              className="claros-hero-layer-near pointer-events-none absolute -bottom-[9%] -left-[16%] h-auto w-[80%] sm:w-[64%]"
              src="/images/claros-paper-layer-near.webp"
              width={1200}
              height={400}
              alt=""
              decoding="async"
              fetchPriority="low"
            />
          </div>
        </section>

        <section
          id="how-it-works"
          tabIndex={-1}
          className="px-5 py-[clamp(3rem,5vw,4rem)] sm:px-8"
        >
          <div className="mx-auto max-w-[1180px]">
            <h2 className="text-center font-sans text-3xl font-bold leading-[1.1] tracking-[-0.04em] sm:text-[clamp(2.25rem,1.5rem+1.5vw,2.75rem)]">
              How Claros works
            </h2>
            <ol className="mx-auto mt-8 grid max-w-[28rem] gap-8 sm:mt-10 md:max-w-none md:grid-cols-3 md:gap-0">
              {steps.map(({ title, copy, artworkPosition }) => (
                <li key={title} className="group min-w-0">
                  <div className="claros-workflow-art relative aspect-[1.85/1] overflow-hidden rounded-2xl bg-[var(--claros-blue-soft)] md:rounded-none md:group-first:rounded-l-3xl md:group-last:rounded-r-3xl">
                    <img
                      className={cn(
                        "absolute top-1/2 h-auto w-[300%] max-w-none -translate-y-1/2",
                        artworkPosition,
                      )}
                      src="/images/claros-paper-workflow.webp"
                      width={1800}
                      height={600}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                  <div className="pt-4 md:border-l md:border-[var(--claros-line)] md:px-5 md:pt-6 md:group-first:border-l-0 md:group-first:pl-0 lg:px-7">
                    <h3 className="text-xl font-semibold tracking-[-0.025em] lg:text-2xl">
                      {title}
                    </h3>
                    <p className="mt-2 max-w-[36ch] text-base leading-7 text-[var(--claros-muted)]">
                      {copy}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          id="accessibility"
          tabIndex={-1}
          aria-labelledby="accessibility-title"
          className="scroll-mt-4 px-5 py-8 sm:px-8 sm:py-12"
        >
          <div className="mx-auto grid max-w-[1180px] overflow-clip rounded-3xl bg-[var(--claros-blue-soft)] md:grid-cols-[1.12fr_1fr]">
            <div className="relative bg-[var(--claros-blue-dark)] px-6 pb-[clamp(6rem,30vw,14.375rem)] pt-6 text-white sm:px-9 sm:pt-9 md:pb-[clamp(7rem,15vw,11.5rem)] lg:px-12 lg:pt-12">
              <h2
                id="accessibility-title"
                className="max-w-[17ch] font-sans text-3xl font-semibold leading-[1.08] tracking-[-0.04em] text-balance sm:text-4xl lg:text-[44px]"
              >
                Speak or type at your own pace.
              </h2>
              <p className="mt-4 max-w-[44ch] text-base leading-7 text-white/90">
                Speak when typing is difficult. Type when that’s easier. Switch
                between them without losing your place.
              </p>
              <div className="mt-6 border-t border-white/30 pt-5">
                <Link
                  to="#pdf-support"
                  className="inline-flex min-h-11 items-center font-semibold text-white underline underline-offset-4"
                >
                  Which PDFs work?
                </Link>
                <p className="max-w-[42ch] text-sm leading-6 text-white/90">
                  You approve the exact words that go into the new PDF. Your
                  original worksheet stays intact.
                </p>
              </div>
              <img
                className="claros-accessibility-fold pointer-events-none absolute -bottom-4 -left-6 h-auto w-[calc(100%+3rem)] max-w-none md:-bottom-7"
                src="/images/claros-paper-accessibility.webp"
                width={768}
                height={256}
                alt=""
                loading="lazy"
                decoding="async"
              />
            </div>
            <div className="relative flex flex-col justify-center bg-[var(--claros-blue-soft)] p-6 shadow-[0_-4px_16px_rgba(17,32,51,.12)] sm:p-9 md:shadow-[-6px_0_16px_rgba(17,32,51,.14)] lg:p-12">
              <h3
                id="pdf-support"
                tabIndex={-1}
                className="scroll-mt-20 text-xl font-semibold tracking-[-0.025em] lg:text-2xl"
              >
                Works with text-based short-answer PDFs
              </h3>
              <dl className="my-5 grid grid-cols-2 divide-x divide-[var(--claros-line-strong)] border-y border-[var(--claros-line-strong)]">
                <div className="flex flex-col-reverse justify-end gap-1 py-4 pr-3">
                  <dt className="text-sm font-medium">Pages per PDF</dt>
                  <dd className="m-0 text-lg font-semibold text-[var(--claros-blue-dark)]">
                    Up to 8
                  </dd>
                </div>
                <div className="flex flex-col-reverse justify-end gap-1 py-4 pl-4 sm:pl-6">
                  <dt className="text-sm font-medium">Questions per PDF</dt>
                  <dd className="m-0 text-lg font-semibold text-[var(--claros-blue-dark)]">
                    Up to 40
                  </dd>
                </div>
              </dl>
              <p className="max-w-[48ch] text-sm leading-6 text-[var(--claros-muted)]">
                Scanned worksheets aren’t supported. If an answer can’t fit
                safely beside a question, Claros uses an attached answer page.
              </p>
              <p className="mt-3 max-w-[48ch] text-sm leading-6 text-[var(--claros-muted)]">
                Use fictional worksheets only. Claros stores your PDF and may
                send extracted text to OpenAI to find questions. You can access
                your work in this browser for up to 24 hours. Stored copies may
                remain longer while cleanup runs.
              </p>
            </div>
          </div>
        </section>

        <section className="px-5 pb-14 pt-6 sm:px-8 sm:pb-[4.5rem] sm:pt-8">
          <div className="claros-paper-cta relative mx-auto max-w-[1180px] overflow-clip rounded-3xl bg-[var(--claros-blue-soft)] px-6 pb-[6.5rem] pt-6 sm:min-h-56 sm:p-9 sm:pr-[min(40%,472px)] lg:py-11 lg:pl-12">
            <div className="relative z-10">
              <h2 className="max-w-[24ch] font-sans text-3xl font-bold leading-[1.12] tracking-[-0.04em] text-balance sm:text-4xl lg:text-[44px]">
                Have a worksheet to finish?
              </h2>
              <PrimaryLink className="mt-5 min-w-40 sm:mt-6" />
            </div>
            <img
              className="claros-cta-fold pointer-events-none absolute -bottom-9 -right-8 h-auto w-[min(85%,270px)] sm:-bottom-11 sm:-right-12 sm:w-[min(46%,460px)] lg:-bottom-12"
              src="/images/claros-paper-cta.webp"
              width={800}
              height={400}
              alt=""
              loading="lazy"
              decoding="async"
            />
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--claros-line)] px-5 py-7 sm:px-8">
        <div className="mx-auto max-w-[1180px]">
          <Brand />
        </div>
      </footer>
    </div>
  );
}
