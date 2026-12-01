'use client';
import { useLayoutEffect, useRef } from 'react';

/** Motion v2: one highlight that slides to the header tab you're on.
 *  Lives inside the header nav (mounted in admin/layout, so it survives
 *  navigation). Inert unless an ancestor has data-motion="v2". */
export default function NavHighlight({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const pill = ref.current;
    const nav = pill?.parentElement;
    if (!pill || !nav || !pill.closest('[data-motion="v2"]')) return;

    const place = () => {
      const tab = nav.querySelector<HTMLElement>(':scope > [aria-current="page"], :scope > * > [aria-current="page"]');
      if (!tab) { pill.classList.remove('on'); return; }
      const n = nav.getBoundingClientRect(), t = tab.getBoundingClientRect();
      pill.style.translate = `${t.left - n.left}px 0`;
      pill.style.width = `${t.width}px`;
      // First placement jumps; every later one slides from where it was.
      if (pill.classList.contains('on')) pill.classList.add('moving');
      pill.classList.add('on');
    };
    place();
    // Badges and late-loading fonts change tab widths: follow them.
    const ro = new ResizeObserver(place);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [pathname]);

  return <span ref={ref} className="nav-v2-pill" aria-hidden="true" />;
}
