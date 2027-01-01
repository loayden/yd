import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { journeyState, resetJourneyInteraction } from './star-boy/journeyState.js';
import { detectStageQuality, supportsWebGL2 } from './star-boy/capabilities.js';
import {
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  emptyPaymentConfig,
  readEvidence,
  readOrders,
  readPaymentConfig,
  saveOrder,
  savePaymentConfig,
  updateOrderStatus,
} from './paymentStore.js';

const LazyStarBoyStage = lazy(() => import('./star-boy/StarBoyStage.jsx'));

class StarBoyErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    this.props.onError?.(error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const asset = (file) => encodeURI(`/${file}`);
const SIZE_PRICES = { '50 ml': 450, '100 ml': 750 };
const formatPrice = (price) => `EGP ${Number(price).toLocaleString('en-US')}`;
const JOURNEY_BOTTLE = asset('yd-signature-bottle-optimized.png');

function useReveal() {
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      node.classList.add('is-visible');
      return undefined;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      node.classList.add('is-visible');
      observer.unobserve(node);
    }, { rootMargin: '0px 0px -10% 0px', threshold: 0 });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return ref;
}

const bottleJourneyFrames = [
  { at: 0, x: 71, y: 54, scale: .9, rx: 0, ry: 0, opacity: 1, glow: .82 },
  { at: .16, x: 84, y: 47, scale: .72, rx: -3, ry: -8, opacity: .96, glow: .62 },
  { at: .31, x: 22, y: 76, scale: .44, rx: 3, ry: 7, opacity: .22, glow: .3 },
  { at: .5, x: 72, y: 56, scale: .58, rx: -2, ry: -5, opacity: .7, glow: .58 },
  { at: .68, x: 83, y: 67, scale: .42, rx: 2, ry: 6, opacity: .2, glow: .28 },
  { at: .84, x: 27, y: 55, scale: .84, rx: -2, ry: -4, opacity: .96, glow: .76 },
  { at: .94, x: 72, y: 65, scale: .28, rx: 0, ry: 2, opacity: .12, glow: .18 },
  { at: 1, x: 72, y: 65, scale: .18, rx: 0, ry: 0, opacity: 0, glow: 0 },
];

function sampleBottleJourney(progress) {
  const first = bottleJourneyFrames[0];
  const last = bottleJourneyFrames[bottleJourneyFrames.length - 1];
  if (progress <= first.at) return first;
  if (progress >= last.at) return last;
  for (let index = 1; index < bottleJourneyFrames.length; index += 1) {
    const next = bottleJourneyFrames[index];
    if (progress > next.at) continue;
    const previous = bottleJourneyFrames[index - 1];
    const localProgress = (progress - previous.at) / (next.at - previous.at);
    const eased = localProgress * localProgress * (3 - 2 * localProgress);
    return Object.fromEntries(Object.keys(previous).map((key) => [key, key === 'at' ? progress : previous[key] + (next[key] - previous[key]) * eased]));
  }
  return last;
}

function interpolateBottleJourney(progress) {
  const state = { ...sampleBottleJourney(progress) };
  // Hold a square-on hero pose through the initial viewport so the landing
  // composition (progress ~0.06-0.09) is frontal, then ease the scroll turn in
  // toward the .16 keyframe. Position, scale, opacity and glow keep following
  // the original curve untouched so the frame stays registered to the layout.
  if (progress < .16) {
    const t = Math.min(1, Math.max(0, (progress - .10) / .06));
    const turn = t * t * (3 - 2 * t);
    state.rx = (state.rx || 0) * turn;
    state.ry = (state.ry || 0) * turn;
  }
  return state;
}

function useBottleJourney(rootRef, visualRef, onOpenProduct) {
  useEffect(() => {
    const root = rootRef.current;
    const visual = visualRef.current;
    if (!root || !visual) return undefined;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const compactLayout = window.matchMedia('(max-width: 900px)');
    let frame = 0;
    let motionFrame = 0;
    let disposed = false;
    const presentation = { current: null, target: null, lastTime: 0 };
    const productCards = [...root.querySelectorAll('.product-card')];
    const storySection = root.querySelector('#story');
    const starBoyTarget = productCards.map((card) => ({
      card,
      image: card.querySelector('.product-image'),
      button: card.querySelector('.product-image-wrap'),
      product: products.find((item) => item.name === card.querySelector('.product-info h3')?.textContent),
    })).find(({ product }) => product?.id === products[0].id);

    function writePresentation(values) {
      visual.style.setProperty('--journey-x', `${values.x}%`);
      visual.style.setProperty('--journey-y', `${values.y}%`);
      visual.style.setProperty('--journey-scale', values.scale.toFixed(4));
      visual.style.setProperty('--journey-width', `${values.width}px`);
      visual.style.setProperty('--journey-rx', `${values.rx.toFixed(2)}deg`);
      visual.style.setProperty('--journey-ry', `${values.ry.toFixed(2)}deg`);
      visual.style.setProperty('--journey-opacity', values.opacity.toFixed(4));
      visual.style.setProperty('--journey-glow', values.glow.toFixed(4));
    }

    function animatePresentation(time) {
      motionFrame = 0;
      if (disposed || !presentation.target) return;
      if (!presentation.current) presentation.current = { ...presentation.target };
      const elapsed = presentation.lastTime ? Math.min(.05, (time - presentation.lastTime) / 1000) : .016;
      presentation.lastTime = time;
      const amount = 1 - Math.exp(-30 * elapsed);
      let settled = true;
      const next = {};
      Object.keys(presentation.target).forEach((key) => {
        const value = presentation.current[key] + (presentation.target[key] - presentation.current[key]) * amount;
        next[key] = value;
        if (Math.abs(presentation.target[key] - value) > .002) settled = false;
      });
      if (settled) presentation.current = { ...presentation.target };
      else presentation.current = next;
      writePresentation(presentation.current);
      if (!settled) motionFrame = window.requestAnimationFrame(animatePresentation);
    }

    function schedulePresentation() {
      if (!motionFrame) motionFrame = window.requestAnimationFrame(animatePresentation);
    }

    function applyJourney() {
      frame = 0;
      if (disposed || reducedMotion.matches) return;
      const rect = root.getBoundingClientRect();
      const travel = Math.max(rect.height - window.innerHeight * .24, 1);
      const viewportPoint = window.innerHeight * .42;
      const progress = Math.min(1, Math.max(0, (viewportPoint - rect.top) / travel));
      const state = interpolateBottleJourney(progress);
      const rawScrollYaw = progress * Math.PI * 2;
      const starBounds = starBoyTarget?.image?.getBoundingClientRect();
      const storyBounds = storySection?.getBoundingClientRect();
      const clamp01 = (value) => Math.min(1, Math.max(0, value));
      const smooth = (value) => value * value * (3 - 2 * value);
      // Use the product image's live viewport rect as the single target. The
      // bottle never switches to a second animation system or remounts: it
      // interpolates from the journey curve into the card, holds there, then
      // interpolates from that exact card position into the dock.
      const starDocumentTop = starBounds ? starBounds.top + window.scrollY : 0;
      const cardArrivalScroll = starBounds
        ? starDocumentTop - window.innerHeight * .45
        : 0;
      const transitionStartScroll = starBounds
        ? Math.max(window.innerHeight * .55, cardArrivalScroll - window.innerHeight * .7)
        : 0;
      const approachProgress = starBounds
        ? clamp01((window.scrollY - transitionStartScroll) / Math.max(cardArrivalScroll - transitionStartScroll, 1))
        : 0;
      const storyEnter = storyBounds
        ? clamp01((window.innerHeight * .86 - storyBounds.top) / (window.innerHeight * .32))
        : 0;
      const storyExit = storyBounds
        ? clamp01(storyBounds.bottom / (window.innerHeight * .32))
        : 0;
      const storyBlend = Math.min(storyEnter, storyExit);
      const leaveProgress = starBounds ? clamp01((window.innerHeight * .38 - starBounds.bottom) / (window.innerHeight * .45)) : 0;
      const approachBlend = smooth(approachProgress);
      const leaveBlend = smooth(leaveProgress);
      // The product photograph is front-facing. Ease the continuous scroll
      // yaw into that same front pose as the 3D bottle lands on the image,
      // then restart the forward travel from that pose as it leaves for dock.
      journeyState.scrollYaw = rawScrollYaw * (1 - approachBlend) + rawScrollYaw * leaveBlend;
      const overStarBoy = Boolean(starBounds && starBounds.bottom > window.innerHeight * .2 && starBounds.top < window.innerHeight * .82);
      const dockStarBoy = leaveProgress > .98;
      const approachingStarBoy = Boolean(approachProgress > 0 && leaveProgress === 0);
      const cardTarget = starBounds && (approachProgress > 0 || leaveProgress > 0) ? starBounds : null;
      const betweenScenes = Boolean(starBounds && !overStarBoy && !approachingStarBoy && !dockStarBoy && window.scrollY > window.innerHeight * .55);
      const activeProduct = overStarBoy ? starBoyTarget : null;
      const baseX = compactLayout.matches
        ? 50 + (state.x - 57) * (window.innerWidth <= 520 ? 1.05 : 1.05)
        : state.x;
      const baseY = compactLayout.matches
        ? window.innerWidth <= 520 ? Math.min(68, state.y + 7) : Math.min(72, state.y + 14)
        : state.y;
      const dockWidth = window.innerWidth <= 520 ? 68 : 92;
      const dockHeight = dockWidth / .449;
      const heroWidth = window.innerWidth <= 520 ? 270 : 430;
      const dockX = ((window.innerWidth - (window.innerWidth <= 520 ? 14 : 22) - dockWidth * .5) / window.innerWidth) * 100;
      const dockY = ((window.innerHeight - (window.innerWidth <= 520 ? 14 : 20) - dockHeight * .5) / window.innerHeight) * 100;
      const photoScale = cardTarget
        ? Math.max(cardTarget.width / STAR_BOY_PHOTO.width, cardTarget.height / STAR_BOY_PHOTO.height)
        : 0;
      const photoRenderedWidth = STAR_BOY_PHOTO.width * photoScale;
      const photoRenderedHeight = STAR_BOY_PHOTO.height * photoScale;
      const photoOffsetX = cardTarget ? (cardTarget.width - photoRenderedWidth) * .5 : 0;
      const photoOffsetY = cardTarget ? (cardTarget.height - photoRenderedHeight) * .5 : 0;
      const photoBottleWidth = (STAR_BOY_PHOTO.bottle.right - STAR_BOY_PHOTO.bottle.left) * photoScale;
      const photoBottleHeight = (STAR_BOY_PHOTO.bottle.bottom - STAR_BOY_PHOTO.bottle.top) * photoScale;
      const photoBottleCenterX = cardTarget
        ? cardTarget.left + photoOffsetX + ((STAR_BOY_PHOTO.bottle.left + STAR_BOY_PHOTO.bottle.right) * .5) * photoScale
        : 0;
      const photoBottleCenterY = cardTarget
        ? cardTarget.top + photoOffsetY + ((STAR_BOY_PHOTO.bottle.top + STAR_BOY_PHOTO.bottle.bottom) * .5) * photoScale
        : 0;
      const cardX = cardTarget ? (photoBottleCenterX / window.innerWidth) * 100 : baseX;
      const cardY = cardTarget ? (photoBottleCenterY / window.innerHeight) * 100 : baseY;
      const cardFrameWidth = cardTarget
        ? ((photoBottleWidth / STAR_BOY_MODEL_VISIBLE.width) * .55)
          + ((photoBottleHeight * .449 / STAR_BOY_MODEL_VISIBLE.height) * .45)
        : heroWidth;
      const baseScale = compactLayout.matches
        ? window.innerWidth <= 520 ? Math.min(.68, state.scale) : Math.min(.88, state.scale)
        : state.scale;
      const xToCard = baseX + (cardX - baseX) * approachBlend;
      const yToCard = baseY + (cardY - baseY) * approachBlend;
      const x = xToCard + (dockX - cardX) * leaveBlend;
      const y = yToCard + (dockY - cardY) * leaveBlend;
      const scale = baseScale + (1 - baseScale) * approachBlend;
      const journeyWidth = (heroWidth + (cardFrameWidth - heroWidth) * approachBlend)
        + (dockWidth - cardFrameWidth) * leaveBlend;
      const cardReached = approachProgress >= .999 && leaveProgress === 0;
      // Fade only while travelling toward the card. Once the live card target
      // is reached, restore full visibility so the 3D bottle visibly replaces
      // the card artwork. It stays fully visible while leaving for the dock.
      const opacity = cardReached
        ? .5
        : leaveProgress > 0
          ? 1
          : Math.min(
            Math.max(.16, 1 - .84 * approachBlend),
            1 - .78 * storyBlend,
          );
      journeyState.rx = state.rx;
      journeyState.ry = state.ry;
      journeyState.mode = activeProduct ? 'product' : dockStarBoy ? 'docked' : approachingStarBoy || leaveProgress > 0 ? 'approach' : 'hero';
      presentation.target = {
        x,
        y,
        scale,
        width: journeyWidth,
        rx: state.rx,
        ry: state.ry,
        opacity,
        glow: state.glow,
      };
      schedulePresentation();
      visual.classList.toggle('is-over-product', Boolean(activeProduct));
      visual.classList.toggle('is-docked', dockStarBoy);
      visual.classList.toggle('is-between-scenes', betweenScenes);
      visual.classList.toggle('is-approaching-card', approachingStarBoy && !cardReached);
      visual.classList.toggle('is-card-pause', cardReached);
      visual.classList.toggle('is-leaving-card', leaveProgress > 0);
      visual.dataset.productName = activeProduct?.product?.name || '';
    }

    function scheduleJourney() {
      if (frame || reducedMotion.matches) return;
      frame = window.requestAnimationFrame(applyJourney);
    }

    journeyState.reduced = reducedMotion.matches;
    if (reducedMotion.matches) {
      journeyState.rx = 0;
      journeyState.ry = 0;
      journeyState.mode = 'hero';
      visual.classList.add('is-reduced');
    } else {
      visual.classList.remove('is-reduced');
      applyJourney();
      window.addEventListener('scroll', scheduleJourney, { passive: true });
      window.addEventListener('resize', scheduleJourney);
    }

    const resizeObserver = 'ResizeObserver' in window ? new ResizeObserver(scheduleJourney) : null;
    resizeObserver?.observe(root);

    function handleMotionPreference(event) {
      journeyState.reduced = event.matches;
      if (event.matches) {
        journeyState.rx = 0;
        journeyState.ry = 0;
        journeyState.scrollYaw = 0;
        journeyState.mode = 'hero';
        visual.classList.add('is-reduced');
        visual.style.removeProperty('--journey-opacity');
      } else {
        visual.classList.remove('is-reduced');
        applyJourney();
      }
    }
    reducedMotion.addEventListener?.('change', handleMotionPreference);
    compactLayout.addEventListener?.('change', scheduleJourney);

    return () => {
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      if (motionFrame) window.cancelAnimationFrame(motionFrame);
      window.removeEventListener('scroll', scheduleJourney);
      window.removeEventListener('resize', scheduleJourney);
      reducedMotion.removeEventListener?.('change', handleMotionPreference);
      compactLayout.removeEventListener?.('change', scheduleJourney);
      resizeObserver?.disconnect();
    };
  }, [rootRef, visualRef]);
}

function useDialogFocus(open, onClose) {
  const dialogRef = useRef(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open || !dialogRef.current) return undefined;
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    const getFocusable = () => [...dialog.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    const focusable = getFocusable();
    window.requestAnimationFrame(() => focusable[0]?.focus());

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const currentFocusable = getFocusable();
      if (!currentFocusable.length) return;
      const first = currentFocusable[0];
      const last = currentFocusable[currentFocusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [open]);

  return dialogRef;
}

function useExitClose(onClose) {
  const [closing, setClosing] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  function close() {
    if (closing) return;
    setClosing(true);
    timerRef.current = window.setTimeout(onClose, 260);
  }

  return { closing, close };
}

const products = [
  ['star-boy', 'STAR BOY', 'Men', 'Jean Paul Gaultier Ultra Male', ['Pear', 'Lavender', 'Mint', 'Bergamot', 'Lemon'], 'WhatsApp Image 2026-12-21 at 03.29.44.jpeg'],
  ['james-bond', 'JAMES BOND', 'Men', 'Jean Paul Gaultier Le Male Elixir', ['Lavender', 'Mint', 'Vanilla', 'Benzoin', 'Honey', 'Tonka bean', 'Tobacco'], 'WhatsApp Image 2026-12-21 at 03.29.45.jpeg'],
  ['noire', 'NOIRÉ', 'Men', 'Bleu de Chanel', ['Grapefruit', 'Lemon', 'Mint', 'Pink pepper', 'Ginger', 'Nutmeg', 'Jasmine'], 'WhatsApp Image 2026-12-21 at 03.29.45 (2).jpeg'],
  ['call-me', 'CALL ME', 'Men', 'Valentino Born in Roma Intense', ['Vanilla', 'Bergamot', 'Lavender', 'Cinnamon', 'Vetiver'], 'WhatsApp Image 2026-12-21 at 03.29.45 (1).jpeg'],
  ['anchor', 'ANCHOR', 'Men', 'YSL Y', ['Apple', 'Ginger', 'Bergamot', 'Sage', 'Juniper berries', 'Geranium'], 'WhatsApp Image 2026-12-21 at 03.29.46.jpeg'],
  ['aura', 'AURA', 'Men', 'Dior Homme Intense', ['Lavender', 'Iris', 'Ambrette', 'Pear', 'Virginia cedar', 'Vetiver'], 'WhatsApp Image 2026-12-21 at 03.29.46 (1).jpeg'],
  ['heat', 'HEAT', 'Men', 'Emporio Armani Stronger With You', ['Cardamom', 'Pink pepper', 'Mint', 'Violet leaf', 'Pineapple', 'Sage', 'Lavender'], 'WhatsApp Image 2026-12-21 at 03.29.46 (2).jpeg'],
  ['afterparty', 'AFTERPARTY', 'Men', 'Versace Eros', ['Mint', 'Lemon', 'Green apple', 'Tonka bean', 'Geranium', 'Ambroxan'], 'WhatsApp Image 2026-12-21 at 03.29.46 (3).jpeg'],
  ['goldy', 'GOLDY', 'Women', 'Burberry Gold', ['Bergamot', 'Golden apple', 'Rose', 'Jasmine', 'Vanilla', 'Amber', 'Musk'], 'WhatsApp Image 2026-12-21 at 03.29.50.jpeg'],
  ['freedom', 'FREEDOM', 'Women', 'YSL Libre', ['Lavender', 'Mandarin orange', 'Black currant', 'Petitgrain', 'Orange blossom', 'Jasmine'], 'WhatsApp Image 2026-12-21 at 03.29.49.jpeg'],
  ['sexy', 'SEXY', 'Women', 'Jean Paul Gaultier La Belle', ['Lavender', 'Cardamom', 'Bergamot', 'Artemisia', 'Cinnamon', 'Orange blossom'], 'WhatsApp Image 2026-12-21 at 03.29.51.jpeg'],
  ['after-dark', 'AFTER DARK', 'Women', 'YSL Black Opium', ['Cherry', 'Green mandarin', 'Jasmine', 'Orange blossom', 'Black tea', 'Vanilla', 'Coffee'], 'WhatsApp Image 2026-12-21 at 03.29.51 (4).jpeg'],
  ['roselle', 'ROSELLE', 'Women', 'Parfums de Marly Delina', ['Lychee', 'Rhubarb', 'Bergamot', 'Nutmeg', 'Turkish rose', 'Peony', 'Vanilla'], 'WhatsApp Image 2026-12-21 at 03.29.51 (1).jpeg'],
  ['amora', 'AMORA', 'Women', 'Valentino Donna Born in Roma Intense', ['Bourbon vanilla', 'Amber', 'Blackcurrant', 'Jasmine', 'Benzoin', 'Ambergris'], 'WhatsApp Image 2026-12-21 at 03.29.51 (5).jpeg'],
  ['irise', 'IRISÉ', 'Women', 'Prada Paradoxe', ['Pear', 'Tangerine', 'Bergamot', 'Orange blossom', 'Neroli', 'Jasmine sambac'], 'WhatsApp Image 2026-12-21 at 03.29.51 (2).jpeg'],
  ['cream', 'CREAM', 'Unisex', 'Bianco Latte', ['Caramel', 'Coumarin', 'Honey', 'Vanilla', 'White musk'], 'WhatsApp Image 2026-12-21 at 03.29.48.jpeg'],
  ['crystal-red', 'CRYSTAL RED', 'Unisex', 'Baccarat Rouge 540', ['Jasmine', 'Saffron', 'Cedarwood', 'Amber', 'Musk'], 'WhatsApp Image 2026-12-21 at 03.29.47 (1).jpeg'],
  ['bourbon', 'BOURBON', 'Unisex', 'Khamrah Qahwa', ['Cinnamon', 'Cardamom', 'Coffee beans', 'Dates', 'Vanilla', 'Caramel'], 'WhatsApp Image 2026-12-21 at 03.29.47.jpeg'],
].map(([id, name, collection, inspiredBy, notes, file]) => ({
  id,
  name,
  collection,
  category: collection.toLowerCase(),
  price: SIZE_PRICES['50 ml'],
  size: '50 ml',
  kind: 'Eau de parfum',
  notes,
  inspiredBy,
  description: `Y&D ${name} — inspired by ${inspiredBy}.`,
  story: `A considered interpretation of ${inspiredBy}.`,
  image: asset(file),
  accent: collection === 'Women' ? 'chalk' : collection === 'Unisex' ? 'copper' : 'ink',
  badge: collection,
  detail: `Y&D ${name} is inspired by ${inspiredBy}. Explore the composition through its note structure, then choose the size that suits your ritual.`,
}));

const navItems = [
  { label: 'The house', page: 'story' },
  { label: 'Collection', page: 'collection' },
  { label: 'Contact', page: 'contact' },
];

const scentFamilies = ['Woody', 'Floral', 'Amber', 'Fresh'];
const familyTerms = {
  Woody: ['cedar', 'vetiver', 'wood', 'sandalwood', 'oud'],
  Floral: ['rose', 'jasmine', 'iris', 'lavender', 'peony', 'orange blossom'],
  Amber: ['amber', 'vanilla', 'benzoin', 'tonka', 'caramel', 'honey'],
  Fresh: ['citrus', 'bergamot', 'lemon', 'mint', 'grapefruit', 'apple', 'pear'],
};

function getScentFamily(product) {
  const notes = product.notes.join(' ').toLowerCase();
  return scentFamilies
    .map((family) => ({ family, score: familyTerms[family].reduce((total, term) => total + (notes.includes(term) ? 1 : 0), 0) }))
    .sort((a, b) => b.score - a.score)[0]?.family || 'Amber';
}

function getOccasion(product) {
  if (product.collection === 'Women') return 'Evening & gifting';
  if (product.collection === 'Unisex') return 'Everyday layering';
  return 'After-hours';
}

// Measured from the existing STAR BOY product photograph. These coordinates
// describe the visible bottle inside the 1254px square source, rather than
// the full product-card rectangle.
const STAR_BOY_PHOTO = {
  width: 1254,
  height: 1254,
  bottle: { left: 460, top: 244, right: 820, bottom: 1108 },
};

// Projection of the unchanged model through its fixed near-orthographic
// camera and .449 frame aspect.
const STAR_BOY_MODEL_VISIBLE = { width: .904, height: .971 };

function Icon({ name, size = 18, stroke = 1.5 }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: stroke, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
  const paths = {
    arrow: <><path d="M4 12h15" /><path d="m13 5 7 7-7 7" /></>,
    arrowUp: <><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></>,
    bag: <><path d="M5 8h14l-1 12H6L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>,
    plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
    minus: <path d="M5 12h14" />,
    close: <><path d="m6 6 12 12" /><path d="m18 6-12 12" /></>,
    menu: <><path d="M4 7h16" /><path d="M4 12h16" /></>,
    chevron: <path d="m6 9 6 6 6-6" />,
    pin: <><circle cx="12" cy="10" r="3" /><path d="M18 10c0 5-6 10-6 10S6 15 6 10a6 6 0 1 1 12 0Z" /></>,
    mail: <><rect x="3" y="5" width="18" height="14" rx="1" /><path d="m3 7 9 6 9-6" /></>,
    instagram: <><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.4" cy="6.6" r=".8" fill="currentColor" stroke="none" /></>,
  };
  return <svg {...common}>{paths[name]}</svg>;
}

function Logo({ light = false, onHome }) {
  return <button className={`logo ${light ? 'logo-light' : ''}`} onClick={onHome || (() => window.scrollTo({ top: 0, behavior: 'smooth' }))} aria-label="Y&D home">
    <span className="logo-mark">Y&amp;D</span><span className="logo-sub">maison de parfum</span>
  </button>;
}

function SiteNav({ page, onNavigate, bagCount, onBagOpen, menuOpen, setMenuOpen }) {
  const [scrolled, setScrolled] = useState(() => window.scrollY > 24);
  useEffect(() => {
    const syncScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener('scroll', syncScroll, { passive: true });
    return () => window.removeEventListener('scroll', syncScroll);
  }, []);
  return <>
    <header className={`site-nav ${page === 'home' ? 'nav-over-hero' : ''} ${scrolled ? 'nav-scrolled' : ''} ${menuOpen ? 'menu-open' : ''}`}>
      <Logo onHome={() => onNavigate('home')} />
      <nav className="desktop-nav" aria-label="Primary navigation">
         <button className={page === 'home' ? 'active' : ''} aria-current={page === 'home' ? 'page' : undefined} onClick={() => onNavigate('home')}>Home</button>
         {navItems.map((item) => <button key={item.label} className={page === item.page ? 'active' : ''} aria-current={page === item.page ? 'page' : undefined} onClick={() => onNavigate(item.page)}>{item.label}</button>)}
      </nav>
      <div className="nav-actions">
        <span className="nav-location">EG / EN</span>
        <button className="bag-button" onClick={onBagOpen} aria-label={`Shopping bag, ${bagCount} items`}><span>Bag</span><span className="bag-count">{bagCount}</span></button>
        <button className="mobile-menu-button" onClick={() => setMenuOpen(!menuOpen)} aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls="mobile-navigation"><Icon name={menuOpen ? 'close' : 'menu'} size={21} /></button>
      </div>
    </header>
    <div id="mobile-navigation" className={`mobile-menu ${menuOpen ? 'open' : ''}`} role="navigation" aria-label="Mobile navigation" aria-hidden={!menuOpen}>
      <div className="mobile-menu-inner">
        <p className="eyebrow">Navigation / Y&amp;D</p>
        <button tabIndex={menuOpen ? 0 : -1} onClick={() => { onNavigate('home'); setMenuOpen(false); }}>Home <Icon name="arrow" /></button>
        {navItems.map((item) => <button tabIndex={menuOpen ? 0 : -1} key={item.label} onClick={() => { onNavigate(item.page); setMenuOpen(false); }}>{item.label} <Icon name="arrow" /></button>)}
      <div className="mobile-menu-footer"><span>Egypt · Online</span><span>Est. 2026</span></div>
      </div>
    </div>
  </>;
}

function Button({ children, onClick, variant = 'dark', type = 'button', className = '' }) {
  return <button type={type} className={`button button-${variant} ${className}`} onClick={onClick}>{children}</button>;
}

function BottleJourney({ rootRef, visualRef, onOpenProduct }) {
  useBottleJourney(rootRef, visualRef, onOpenProduct);
  const [stage, setStage] = useState('idle');
  const [quality, setQuality] = useState('high');
  const [focused, setFocused] = useState(false);
  const [activeMaterial, setActiveMaterial] = useState('glass');
  const [controlsExpanded, setControlsExpanded] = useState(false);
  const [interacted, setInteracted] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [backView, setBackView] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [sensitivity, setSensitivity] = useState(1);
  const [tiltEnabled, setTiltEnabled] = useState(false);
  const [lowPower, setLowPower] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let idleId = null;
    let timer = null;

    function startStage() {
      if (cancelled) return;
      if (!supportsWebGL2()) {
        setStage('fallback');
        return;
      }
      const detectedQuality = detectStageQuality();
      setQuality(detectedQuality);
      setLowPower(detectedQuality === 'low');
      setStage('loading');
    }

    if ('requestIdleCallback' in window) {
      idleId = window.requestIdleCallback(startStage, { timeout: 900 });
    } else {
      timer = window.setTimeout(startStage, 320);
    }

    return () => {
      cancelled = true;
      if (idleId !== null && 'cancelIdleCallback' in window) window.cancelIdleCallback(idleId);
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (stage !== 'loading') return undefined;
    const timeout = window.setTimeout(() => {
      journeyState.ready = false;
      setStage('fallback');
    }, 15000);
    return () => window.clearTimeout(timeout);
  }, [stage]);

  useEffect(() => () => {
    journeyState.ready = false;
    journeyState.focused = false;
    journeyState.autoRotate = false;
    journeyState.backView = false;
    journeyState.zoom = 1;
    journeyState.dragSensitivity = 1;
    journeyState.deviceTiltX = 0;
    journeyState.deviceTiltY = 0;
    resetJourneyInteraction();
  }, []);

  useEffect(() => {
    journeyState.focused = focused;
    document.body.classList.toggle('bottle-focus-open', focused);
    if (!focused) {
      journeyState.autoRotate = false;
      setAutoRotate(false);
      setTiltEnabled(false);
      journeyState.deviceTiltX = 0;
      journeyState.deviceTiltY = 0;
    }
    return () => document.body.classList.remove('bottle-focus-open');
  }, [focused]);

  const focusPanelRef = useDialogFocus(focused, () => setFocused(false));

  useEffect(() => {
    journeyState.autoRotate = autoRotate && focused;
  }, [autoRotate, focused]);

  useEffect(() => {
    journeyState.backView = backView;
  }, [backView]);

  useEffect(() => {
    journeyState.zoom = zoom;
  }, [zoom]);

  useEffect(() => {
    journeyState.dragSensitivity = sensitivity;
  }, [sensitivity]);

  useEffect(() => {
    if (!tiltEnabled) return undefined;
    const handleOrientation = (event) => {
      journeyState.deviceTiltX = Math.max(-1, Math.min(1, (event.gamma || 0) / 45));
      journeyState.deviceTiltY = Math.max(-1, Math.min(1, (event.beta || 0) / 60));
    };
    window.addEventListener('deviceorientation', handleOrientation, { passive: true });
    return () => {
      window.removeEventListener('deviceorientation', handleOrientation);
      journeyState.deviceTiltX = 0;
      journeyState.deviceTiltY = 0;
    };
  }, [tiltEnabled]);

  async function toggleDeviceTilt() {
    if (tiltEnabled) {
      setTiltEnabled(false);
      return;
    }
    const Orientation = window.DeviceOrientationEvent;
    if (!Orientation) return;
    if (typeof Orientation.requestPermission === 'function') {
      try {
        if (await Orientation.requestPermission() !== 'granted') return;
      } catch {
        return;
      }
    }
    setTiltEnabled(true);
  }

  function resetBottle() {
    journeyState.targetYaw = 0;
    journeyState.targetPitch = 0;
    journeyState.spinYaw = 0;
    journeyState.spinPitch = 0;
    journeyState.backView = false;
    setBackView(false);
    setZoom(1);
  }

  const has3d = stage === 'ready';
  const materialDetails = {
    glass: ['The glass', 'Sculpted glass catches the warm amber light.'],
    cap: ['The cap', 'A polished dark crown finishes the silhouette.'],
    label: ['The label', 'A quiet label keeps STAR BOY in focus.'],
  };

  return <div className={`bottle-journey ${focused ? 'is-focused' : ''}`} ref={visualRef}>
    <div className="journey-glow" />
    <div className={`journey-bottle-frame ${has3d ? 'has-3d' : ''}`}>
      <button className="journey-product-link" aria-label="Open STAR BOY fragrance" onClick={() => onOpenProduct(products[0])}>
        <img src={JOURNEY_BOTTLE} alt="STAR BOY perfume bottle" width="2400" height="1500" decoding="async" fetchPriority="high" />
      </button>
      <div className={`journey-canvas-layer ${stage === 'loading' || stage === 'ready' ? 'is-mounted' : ''} ${has3d ? 'is-ready' : ''}`}>
        {(stage === 'loading' || stage === 'ready') && <StarBoyErrorBoundary onError={() => { journeyState.ready = false; setStage('fallback'); }}>
          <Suspense fallback={null}>
            <LazyStarBoyStage quality={quality} onInteraction={() => setInteracted(true)} onZoomChange={setZoom} onReset={() => setBackView(false)} onReady={() => { journeyState.ready = true; setStage('ready'); }} />
          </Suspense>
        </StarBoyErrorBoundary>}
      </div>
      {stage === 'loading' && <span className="journey-load-note" role="status">Preparing the bottle view…</span>}
      {stage === 'fallback' && <span className="journey-fallback-note">Still the same bottle, shown in its studio photograph.</span>}
      <button className="journey-3d-hit" tabIndex={-1} aria-hidden="true" onClick={() => onOpenProduct(products[0])} />
      <span className="journey-specular" />
    </div>
    {focused && <button className="journey-focus-backdrop" onClick={() => setFocused(false)} aria-label="Close bottle focus view" />}
    {has3d && <button className="journey-focus-toggle" onClick={() => setFocused((value) => !value)} aria-pressed={focused} aria-label={focused ? 'Close bottle focus view' : 'Focus on the STAR BOY bottle'}>{focused ? 'Close view' : 'Explore bottle'}</button>}
    {focused && <section ref={focusPanelRef} className="journey-material-panel" role="dialog" aria-modal="true" aria-label="Bottle details and controls" tabIndex={-1}>
      <div className="journey-material-tabs" role="tablist" aria-label="Bottle materials">
        {Object.entries(materialDetails).map(([key, [title]]) => <button key={key} role="tab" aria-selected={activeMaterial === key} className={activeMaterial === key ? 'active' : ''} onClick={() => setActiveMaterial(key)}>{title}</button>)}
      </div>
      <p>{materialDetails[activeMaterial][1]}</p>
      <div className="journey-controls journey-primary-controls">
        <button onClick={resetBottle}>Reset view</button>
        <button aria-pressed={backView} onClick={() => { setBackView((value) => !value); journeyState.targetYaw = 0; journeyState.targetPitch = 0; }}>{backView ? 'Show front' : 'Show back'}</button>
        <div className="journey-zoom-controls" aria-label="Bottle zoom"><button aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(.7, Number((value - .1).toFixed(1))))}>−</button><span>{Math.round(zoom * 100)}%</span><button aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(1.5, Number((value + .1).toFixed(1))))}>+</button></div>
      </div>
      <button className="journey-more-toggle" aria-expanded={controlsExpanded} aria-controls="journey-extra-controls" onClick={() => setControlsExpanded((value) => !value)}>{controlsExpanded ? 'Fewer controls' : 'More controls'}</button>
      {controlsExpanded && <div className="journey-extra-controls" id="journey-extra-controls">
        <button aria-pressed={autoRotate} disabled={journeyState.reduced} title={journeyState.reduced ? 'Unavailable while reduced motion is enabled' : undefined} onClick={() => setAutoRotate((value) => !value)}>{autoRotate ? 'Pause rotation' : 'Auto-rotate'}</button>
        <label className="journey-sensitivity">Drag sensitivity<input aria-label="Drag sensitivity" type="range" min=".5" max="1.5" step=".1" value={sensitivity} onChange={(event) => setSensitivity(Number(event.target.value))} /></label>
        {window.DeviceOrientationEvent && <button aria-pressed={tiltEnabled} onClick={toggleDeviceTilt}>{tiltEnabled ? 'Turn off motion tilt' : 'Try motion tilt'}</button>}
        <button aria-pressed={lowPower} onClick={() => { const next = !lowPower; setLowPower(next); const detected = detectStageQuality(); setQuality(next ? 'low' : detected === 'low' ? 'medium' : detected); if (next) setAutoRotate(false); }}>Low-power {lowPower ? 'on' : 'off'}</button>
        <button onClick={() => { setActiveMaterial('label'); setZoom(1.45); }}>Label close-up</button>
      </div>}
      <span>Drag or arrows · R resets · Esc closes</span>
      <button className="journey-scent-link" onClick={() => { setFocused(false); window.setTimeout(() => onOpenProduct(products[0]), 60); }}>Explore STAR BOY scent notes <Icon name="arrow" size={14} /></button>
    </section>}
    <div className="journey-mark"><span>Y&amp;D / signature bottle</span>{has3d && !focused && !interacted && <span className="journey-drag-tip">Drag to rotate</span>}<i /></div>
  </div>;
}

function Home({ onNavigate, onOpenProduct, onAddToBag }) {
  const journeyRef = useRef(null);
  const journeyVisualRef = useRef(null);
  const [joined, setJoined] = useState(false);
  const featured = products.slice(0, 3);
  const manifestoRef = useReveal();
  const featuredRef = useReveal();
  const interludeRef = useReveal();
  const notesRef = useReveal();
  const craftRef = useReveal();
  const newsletterRef = useReveal();

  function handlePointerMove(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width - 0.5) * 2));
    const y = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height - 0.5) * 2));
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      journeyState.pointerX = 0;
      journeyState.pointerY = 0;
      return;
    }
    journeyState.pointerX = x;
    journeyState.pointerY = y;
    journeyVisualRef.current?.style.setProperty('--journey-pointer-rx', `${y * -2.8}deg`);
    journeyVisualRef.current?.style.setProperty('--journey-pointer-ry', `${x * 2.8}deg`);
  }

  function resetPointerTilt() {
    journeyState.pointerX = 0;
    journeyState.pointerY = 0;
    journeyVisualRef.current?.style.setProperty('--journey-pointer-rx', '0deg');
    journeyVisualRef.current?.style.setProperty('--journey-pointer-ry', '0deg');
  }

  return <main ref={journeyRef} className="home-page">
    <ScrollProgress />
    <BottleJourney rootRef={journeyRef} visualRef={journeyVisualRef} onOpenProduct={onOpenProduct} />
    <section className="hero" id="home" data-journey-scene="hero" onPointerMove={handlePointerMove} onPointerLeave={resetPointerTilt}>
      <div className="hero-atmosphere" />
      <div className="hero-grain" />
      <div className="hero-grid">
        <div className="hero-copy reveal-up">
          <p className="eyebrow eyebrow-light"><span className="eyebrow-dot" /> No. 01 / eau de parfum</p>
          <h1>Made for the<br /><em>afterglow.</em></h1>
          <p className="hero-lede">Y&amp;D is a study in atmosphere — fragrances composed for the moments that linger after the room has emptied.</p>
          <div className="hero-actions"><Button variant="light" onClick={() => onNavigate('collection')}>Discover the collection <Icon name="arrow" size={16} /></Button><button className="text-link light-link" onClick={() => document.getElementById('story')?.scrollIntoView({ behavior: 'smooth' })}>Enter the world <Icon name="arrow" size={16} /></button></div>
          <div className="hero-footnote"><span>Independent fragrance house</span><span>Egypt · Online</span></div>
        </div>
        <div className="hero-art">
          <div className="hero-art-caption">The first impression<br /><em>is not the last.</em></div>
          <div className="bottle-stage" aria-hidden="true" />
          <div className="hero-art-index"><span>01</span><i /> <span>18</span></div>
          <div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" />
        </div>
      </div>
      <div className="scroll-cue"><span>Scroll to explore</span><i /></div>
    </section>

    <section ref={manifestoRef} className="manifesto section-cream reveal-on-scroll" id="story" data-journey-scene="story">
      <div className="section-rule"><span>01</span><span>Our point of view</span><span>2026 / ongoing</span></div>
      <div className="manifesto-grid">
        <p className="display-small">A quiet object.<br /><em>A lasting trace.</em></p>
        <div className="manifesto-copy"><p>We make perfume for the space between the notes. For the memory that arrives before the name. Each composition is an invitation to slow down and notice what stays.</p><button className="text-link dark-link" onClick={() => onNavigate('story')}>Read the Y&amp;D story <Icon name="arrow" size={16} /></button></div>
      </div>
    </section>

    <section ref={featuredRef} className="featured section-cream reveal-on-scroll" data-journey-scene="collection">
      <div className="section-heading-row"><div><p className="eyebrow">02 / The edit</p><h2>The essential<br /><em>collection.</em></h2></div><button className="text-link dark-link" onClick={() => onNavigate('collection')}>View all fragrances <Icon name="arrow" size={16} /></button></div>
      <div className="featured-grid">
        {featured.map((product, index) => <ProductCard key={product.id} product={product} index={index} onOpen={onOpenProduct} onAdd={onAddToBag} featured />)}
      </div>
    </section>

    <section ref={interludeRef} className="image-interlude reveal-on-scroll" aria-label="Y&amp;D fragrance ritual" data-journey-scene="ritual">
      <div className="interlude-image" style={{ '--image': `url("${products[16].image}")` }} />
      <div className="interlude-copy"><p className="eyebrow eyebrow-light">The Y&amp;D ritual</p><p className="display-small light-display">Leave a little<br /><em>room for mystery.</em></p><span className="interlude-mark">Y&amp;D / 001</span></div>
    </section>

    <section ref={notesRef} className="notes-section section-cream reveal-on-scroll" data-journey-scene="notes">
      <div className="notes-intro"><p className="eyebrow">03 / A scent, in three acts</p><h2>Find your<br /><em>atmosphere.</em></h2><p>Every Y&amp;D composition is arranged like a small piece of music: an opening, a body, a memory.</p><button className="text-link dark-link" onClick={() => onNavigate('collection')}>Explore the collection <Icon name="arrow" size={16} /></button></div>
      <div className="note-list">
        <button onClick={() => onOpenProduct(products[0])}><span className="note-number">01</span><span><strong>Warm / incandescent</strong><small>For the after-hours · Star Boy</small></span><Icon name="arrow" size={18} /></button>
        <button onClick={() => onOpenProduct(products[8])}><span className="note-number">02</span><span><strong>Soft / luminous</strong><small>For a golden hour · Goldy</small></span><Icon name="arrow" size={18} /></button>
        <button onClick={() => onOpenProduct(products[15])}><span className="note-number">03</span><span><strong>Sweet / enveloping</strong><small>For slow evenings · Cream</small></span><Icon name="arrow" size={18} /></button>
      </div>
    </section>

    <section ref={craftRef} className="craft-section reveal-on-scroll" data-journey-scene="atelier">
      <div className="craft-image" style={{ '--image': `url("${products[17].image}")` }}><div className="craft-image-stamp">Raw material<br />/ study 04</div></div>
      <div className="craft-copy"><p className="eyebrow">04 / In the atelier</p><h2>Concentration<br /><em>over noise.</em></h2><p>We work slowly, in small batches, with an edit of materials chosen for their texture and staying power. Nothing added for the sake of a louder first impression.</p><div className="craft-stats"><div><strong>20%</strong><span>fragrance concentration</span></div><div><strong>2 sizes</strong><span>50 ml and 100 ml</span></div></div><button className="text-link dark-link" onClick={() => onNavigate('story')}>Inside the atelier <Icon name="arrow" size={16} /></button></div>
    </section>

    <section ref={newsletterRef} className="newsletter section-cream reveal-on-scroll" data-journey-scene="final"><p className="eyebrow">The correspondence</p><h2>Notes from<br /><em>the quiet hours.</em></h2><p>Occasional letters on scent, objects and the art of paying attention.</p>{joined ? <div className="newsletter-success"><span>✓</span><p>You are on the list. The next note will find you.</p></div> : <form className="newsletter-form" onSubmit={(event) => { event.preventDefault(); setJoined(true); }}><label className="sr-only" htmlFor="newsletter-email">Email address</label><input id="newsletter-email" type="email" placeholder="Your email address" required /><button type="submit" aria-label="Join the correspondence"><Icon name="arrow" size={18} /></button></form>}</section>
  </main>;
}

function ProductCard({ product, index, onOpen, onAdd, featured = false }) {
  const revealRef = useReveal();
  const [size, setSize] = useState('50 ml');
  const price = SIZE_PRICES[size] || product.price;
  function handleImagePointerMove(event) {
    if (event.pointerType === 'touch') return;
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--spot-x', `${((event.clientX - rect.left) / rect.width) * 100}%`);
    event.currentTarget.style.setProperty('--spot-y', `${((event.clientY - rect.top) / rect.height) * 100}%`);
  }
  function resetImageSpot(event) {
    event.currentTarget.style.removeProperty('--spot-x');
    event.currentTarget.style.removeProperty('--spot-y');
  }
  return <article ref={revealRef} style={{ '--reveal-delay': `${Math.min(index, 7) * 45}ms` }} className={`product-card reveal-on-scroll ${featured ? `featured-card featured-card-${index + 1}` : ''}`}>
    <button className="product-image-wrap" onPointerMove={handleImagePointerMove} onPointerLeave={resetImageSpot} onClick={() => onOpen(product)} aria-label={`View ${product.name}`}>
      <div className={`product-image product-image-${product.accent}`}><img src={product.image} alt={`${product.name} fragrance bottle`} loading={featured ? 'eager' : 'lazy'} decoding="async" /><span className="product-index">{String(index + 1).padStart(2, '0')}</span><span className="product-quick">Quick view <Icon name="arrow" size={14} /></span></div>
    </button>
    <div className="product-info"><div><p className="product-kind">{product.collection} · {product.kind}</p><h3>{product.name}</h3><div className="product-tags"><span>{getScentFamily(product)}</span><span>{getOccasion(product)}</span></div><p className="product-notes">Inspired by {product.inspiredBy}</p></div><div className="product-purchase"><span>{formatPrice(price)}</span><div className="card-size-options" role="group" aria-label={`${product.name} size`}>{['50 ml', '100 ml'].map((option) => <button type="button" key={option} className={size === option ? 'selected' : ''} aria-pressed={size === option} onClick={() => setSize(option)}>{option}</button>)}</div><button className="card-add" onClick={() => onAdd({ ...product, price }, size)} aria-label={`Add ${product.name}, ${size}, to bag`}><Icon name="plus" size={15} /></button></div></div>
  </article>;
}

function Collection({ onOpenProduct, onAddToBag }) {
  const [filter, setFilter] = useState('All');
  const [family, setFamily] = useState('All families');
  const [sort, setSort] = useState('Featured');
  const filters = ['All', 'Men', 'Women', 'Unisex'];
  const visible = products
    .filter((product) => (filter === 'All' || product.collection === filter) && (family === 'All families' || getScentFamily(product) === family))
    .sort((a, b) => sort === 'Name A–Z' ? a.name.localeCompare(b.name) : sort === 'Price: low to high' ? a.price - b.price : sort === 'Price: high to low' ? b.price - a.price : sort === 'Newest' ? products.indexOf(b) - products.indexOf(a) : products.indexOf(a) - products.indexOf(b));
  const heroRef = useReveal();
  const toolbarRef = useReveal();
  const gridRef = useReveal();
  const noteRef = useReveal();
  return <main className="collection-page section-cream">
    <section ref={heroRef} className="collection-hero reveal-on-scroll"><div><p className="eyebrow">Collection / Y&amp;D</p><h1>Find your<br /><em>signature.</em></h1></div><p className="collection-intro">Eighteen considered fragrances across Men, Women and Unisex. Wear them alone, layer them freely, or let the day decide.</p></section>
    <div ref={toolbarRef} className="collection-toolbar reveal-on-scroll"><div className="filter-tabs" role="tablist" aria-label="Filter fragrances">{filters.map((item) => <button key={item} className={filter === item ? 'active' : ''} onClick={() => setFilter(item)} role="tab" aria-selected={filter === item}>{item}</button>)}</div><label className="collection-select">Scent family<select value={family} onChange={(event) => setFamily(event.target.value)} aria-label="Filter by scent family">{['All families', ...scentFamilies].map((item) => <option key={item}>{item}</option>)}</select></label><label className="collection-select">Sort<select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort fragrances">{['Featured', 'Newest', 'Name A–Z', 'Price: low to high', 'Price: high to low'].map((item) => <option key={item}>{item}</option>)}</select></label><span aria-live="polite">{visible.length} fragrances</span></div>
    {visible.length ? <section ref={gridRef} className="collection-grid reveal-on-scroll">{visible.map((product, index) => <ProductCard key={product.id} product={product} index={index} onOpen={onOpenProduct} onAdd={onAddToBag} />)}</section> : <div className="collection-empty"><p className="eyebrow">No fragrances in this edit</p><p>Try another scent family or clear your filters.</p><button className="text-link dark-link" onClick={() => { setFilter('All'); setFamily('All families'); }}>Clear filters <Icon name="arrow" size={16} /></button></div>}
    <section ref={noteRef} className="collection-note reveal-on-scroll"><p className="eyebrow">A note on wear</p><p className="display-small">“The best fragrance does not announce itself.<br /><em>It changes the air around you.”</em></p><span>— Y&amp;D, maison de parfum</span></section>
  </main>;
}

function Story({ onNavigate }) {
  const heroRef = useReveal();
  const introRef = useReveal();
  const originRef = useReveal();
  const splitRef = useReveal();
  const quoteRef = useReveal();
  const endRef = useReveal();
  return <main className="story-page section-cream">
    <section ref={heroRef} className="story-hero reveal-on-scroll"><div className="story-hero-image" style={{ '--image': `url("${products[12].image}")` }} /><div className="story-hero-copy"><p className="eyebrow">The house / A beginning</p><h1>Perfume for<br /><em>what remains.</em></h1></div></section>
    <section ref={introRef} className="story-intro reveal-on-scroll"><p className="eyebrow">01 / The philosophy</p><div><p className="display-small">Y&amp;D began with a question:<br /><em>what if a fragrance could whisper?</em></p><p>Not to disappear. To make space for the wearer. We create intimate fragrances that reveal themselves in layers — a gesture here, a shadow there, a memory you cannot quite place.</p></div></section>
    <section ref={originRef} className="story-origin reveal-on-scroll" aria-labelledby="story-origin-title"><div className="story-origin-copy"><p className="eyebrow">From the founders / The beginning</p><h2 id="story-origin-title">A thoughtful scent.<br /><em>A price that feels right.</em></h2><p>Y&amp;D began with two people searching for a fragrance that balanced quality with a more approachable price. That search became the house: an independent edit of scent interpretations, offered in 50 ml and 100 ml sizes for different ways of wearing fragrance.</p><span className="story-origin-signature">Y&amp;D / Maison de Parfum</span></div><figure className="story-origin-film"><video controls playsInline preload="none" poster={products[0].image} aria-label="Y&D founders sharing how the house began"><source src={asset('Y&D maison de parfume 2.mp4')} type="video/mp4" />Your browser does not support embedded video.</video><figcaption><span>The beginning, in their own words</span><span>01:09</span></figcaption></figure></section>
    <section ref={splitRef} className="story-split reveal-on-scroll"><div className="story-split-image" style={{ '--image': `url("${products[5].image}")` }} /><div className="story-split-copy"><p className="eyebrow">02 / The material</p><h2>Texture is<br /><em>the message.</em></h2><p>We are drawn to materials with a point of view: saffron that glows like a coal, vetiver with the coolness of wet stone, woods that feel lived-in from the first breath. The palette is edited, but never flat.</p><div className="story-rule-list"><span>01 / Luminous</span><span>02 / Tactile</span><span>03 / Unhurried</span></div></div></section>
    <section ref={quoteRef} className="story-quote reveal-on-scroll"><span>03 / A house in progress</span><p>“Scent is the most intimate form of architecture. It builds a room around the body.”</p><strong>— Y&amp;D atelier notes</strong></section>
    <section ref={endRef} className="story-end reveal-on-scroll"><p className="eyebrow">04 / Continue the ritual</p><h2>Meet the<br /><em>collection.</em></h2><button className="text-link dark-link" onClick={() => onNavigate('collection')}>Discover Y&amp;D <Icon name="arrow" size={16} /></button></section>
  </main>;
}

function Contact() {
  const [sent, setSent] = useState(false);
  const layoutRef = useReveal();
  return <main className="contact-page section-cream"><div ref={layoutRef} className="contact-layout reveal-on-scroll"><div className="contact-intro"><p className="eyebrow">Contact / The correspondence</p><h1>Come say<br /><em>hello.</em></h1><p>Questions about a fragrance, a ritual, or an order? Our small team reads every note.</p><div className="contact-details"><span><Icon name="mail" size={16} /> Message us through the form</span><span><Icon name="pin" size={16} /> Egypt · Online orders</span><span><Icon name="instagram" size={16} /> Y&amp;D Fragrances</span></div></div><div className="contact-form-wrap">{sent ? <div className="contact-success"><span className="success-mark">✓</span><p className="eyebrow">Message received</p><h2>Thank you for<br /><em>writing in.</em></h2><p>We will be in touch within two working days.</p><button className="text-link dark-link" onClick={() => setSent(false)}>Send another note <Icon name="arrow" size={16} /></button></div> : <form className="contact-form" onSubmit={(event) => { event.preventDefault(); setSent(true); }}><label>Name<input required name="name" placeholder="Your name" /></label><label>Email<input required type="email" name="email" placeholder="you@example.com" /></label><label>How can we help?<select name="topic" defaultValue=""><option value="" disabled>Select a subject</option><option>Fragrance consultation</option><option>Order support</option><option>Press &amp; partnerships</option></select></label><label>Message<textarea required name="message" rows="5" placeholder="Tell us what is on your mind" /></label><Button type="submit" variant="dark">Send your note <Icon name="arrow" size={16} /></Button></form>}</div></div></main>;
}

function ScrollProgress() {
  const lineRef = useRef(null);
  const labelRef = useRef(null);
  useEffect(() => {
    let frame = 0;
    let activeScene = 'the ritual';
    const scenes = [...document.querySelectorAll('[data-journey-scene]')];
    const names = {
      hero: 'the ritual',
      story: 'our point of view',
      collection: 'the edit',
      ritual: 'room for mystery',
      notes: 'the atmosphere',
      atelier: 'the atelier',
      final: 'the correspondence',
    };
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const progress = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      if (lineRef.current) lineRef.current.style.transform = `scaleY(${progress})`;
      const current = scenes.reduce((active, element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.top <= window.innerHeight * .48 ? element.dataset.journeyScene : active;
      }, 'hero');
      const nextScene = names[current] || 'the ritual';
      if (nextScene !== activeScene) {
        activeScene = nextScene;
        if (labelRef.current) labelRef.current.textContent = `Y&D / ${nextScene}`;
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);
  return <div className="home-scroll-rail" aria-hidden="true"><span className="home-scroll-line"><i ref={lineRef} /></span><span ref={labelRef} className="home-scroll-label">Y&amp;D / the ritual</span></div>;
}

function ProductPanel({ product, onClose, onAdd }) {
  const [size, setSize] = useState(product.size);
  const [quantity, setQuantity] = useState(1);
  const { closing, close } = useExitClose(onClose);
  const dialogRef = useDialogFocus(true, close);
  const sizeOptions = ['50 ml', '100 ml'];
  const activePrice = SIZE_PRICES[size] || product.price;
  const addSelected = () => { onAdd({ ...product, price: activePrice }, size, quantity); close(); };
  return <div className={`overlay-root ${closing ? 'is-closing' : ''}`} role="dialog" aria-modal="true" aria-label={`${product.name} details`}><button className="overlay-backdrop" tabIndex="-1" onClick={close} aria-label="Close product details" /><aside className="product-panel" ref={dialogRef}><button className="panel-close" onClick={close} aria-label="Close"><Icon name="close" size={20} /></button><div className="panel-image" role="img" aria-label={`${product.name} fragrance bottle`} style={{ backgroundImage: `url(${product.image})` }}><span className="panel-image-label">Y&amp;D / {product.collection}</span></div><div className="panel-content"><div className="panel-heading"><div><p className="product-kind">{product.collection} · {product.kind}</p><h2>{product.name}</h2></div><span aria-live="polite">{formatPrice(activePrice)}</span></div><p className="panel-description">An independent Y&amp;D interpretation inspired by {product.inspiredBy}. {product.detail}</p><div className="product-tags panel-tags"><span>{getScentFamily(product)}</span><span>{getOccasion(product)}</span></div><div className="panel-notes-journey"><div><small>Opening</small><strong>{product.notes[0]}</strong></div><i /><div><small>Heart</small><strong>{product.notes[1] || 'The composition'}</strong></div><i /><div><small>Base</small><strong>{product.notes[2] || product.notes[0]}</strong></div></div><div className="wear-guide"><div><strong>Strength</strong><span>{product.kind} · concentrated scent</span></div><div><strong>Wear</strong><span>Longevity varies with skin, weather, and application.</span></div></div><div className="panel-section"><div className="panel-label"><span>Choose your size</span><span aria-live="polite">{formatPrice(activePrice / Number.parseInt(size, 10))} / ml</span></div><div className="size-options">{sizeOptions.map((option) => <button key={option} className={size === option ? 'selected' : ''} aria-pressed={size === option} onClick={() => setSize(option)}>{option} · {formatPrice(SIZE_PRICES[option])}</button>)}</div></div><div className="panel-buy"><div className="quantity"><button onClick={() => setQuantity(Math.max(1, quantity - 1))} aria-label="Decrease quantity"><Icon name="minus" size={14} /></button><span aria-live="polite">{quantity}</span><button onClick={() => setQuantity(quantity + 1)} aria-label="Increase quantity"><Icon name="plus" size={14} /></button></div><Button onClick={addSelected} variant="dark">Add to bag <Icon name="arrow" size={16} /></Button></div><div className="accordions"><details open><summary>The note structure <Icon name="chevron" size={15} /></summary><div className="accordion-body"><span><b>Opening</b>{product.notes[0]}</span><span><b>Heart</b>{product.notes[1] || 'The composition'}</span><span><b>Base</b>{product.notes[2] || product.notes[0]}</span></div></details><details><summary>Shipping & returns <Icon name="chevron" size={15} /></summary><div className="accordion-body"><p>Delivery details and returns are confirmed at checkout.</p></div></details></div></div><div className="panel-sticky-buy"><span>{size} · {formatPrice(activePrice)}</span><Button onClick={addSelected} variant="dark">Add to bag <Icon name="arrow" size={16} /></Button></div></aside></div>;
}

function BagDrawer({ bag, subtotal, onClose, onUpdate, onRemove, onChangeSize, onCheckout }) {
  const { closing, close } = useExitClose(onClose);
  const dialogRef = useDialogFocus(true, close);
  const { closing: checkoutClosing, close: closeCheckout } = useExitClose(onCheckout);
  return <div className={`overlay-root ${closing || checkoutClosing ? 'is-closing' : ''}`} role="dialog" aria-modal="true" aria-label="Shopping bag"><button className="overlay-backdrop" tabIndex="-1" onClick={close} aria-label="Close shopping bag" /><aside className="bag-drawer" ref={dialogRef}><div className="drawer-head"><div><p className="eyebrow">Your selection</p><h2>Shopping bag <span>{bag.length ? `(${bag.reduce((sum, item) => sum + item.quantity, 0)})` : ''}</span></h2></div><button className="panel-close" onClick={close} aria-label="Close"><Icon name="close" size={20} /></button></div>{bag.length === 0 ? <div className="empty-bag"><div className="empty-circle"><Icon name="bag" size={24} /></div><h3>Your bag is quiet.</h3><p>It is waiting for something with a little atmosphere.</p><button className="text-link dark-link" onClick={close}>Continue exploring <Icon name="arrow" size={16} /></button></div> : <><div className="bag-items">{bag.map((item) => <div className="bag-item" key={`${item.id}-${item.size}`}><div className="bag-item-image" role="img" aria-label={`${item.name} fragrance bottle`} style={{ backgroundImage: `url(${item.image})` }} /><div className="bag-item-info"><div className="bag-item-top"><div><p>{item.collection} · {item.kind}</p><h3>{item.name}</h3><select className="bag-size-select" value={item.size} aria-label={`Size of ${item.name}`} onChange={(event) => onChangeSize(item, event.target.value)}>{['50 ml', '100 ml'].map((option) => <option key={option}>{option}</option>)}</select></div><button onClick={() => onRemove(item.id, item.size)} aria-label={`Remove ${item.name}`}><Icon name="close" size={15} /></button></div><div className="bag-item-bottom"><div className="quantity"><button onClick={() => onUpdate(item.id, item.size, item.quantity - 1)} aria-label="Decrease quantity"><Icon name="minus" size={13} /></button><span aria-live="polite">{item.quantity}</span><button onClick={() => onUpdate(item.id, item.size, item.quantity + 1)} aria-label="Increase quantity"><Icon name="plus" size={13} /></button></div><strong>{formatPrice(item.price * item.quantity)}</strong></div></div></div>)}</div><div className="drawer-summary"><div><span>Subtotal</span><strong>{formatPrice(subtotal)}</strong></div><p>Shipping and taxes calculated at checkout.</p><Button variant="dark" onClick={closeCheckout}>Continue to checkout <Icon name="arrow" size={16} /></Button></div></>}</aside></div>;
}

function PaymentMethodCard({ method, label, detail, selected, onSelect, tone }) {
  return <button type="button" className={`payment-method-card ${selected ? 'selected' : ''} payment-method-${tone}`} onClick={onSelect} aria-pressed={selected}>
    <span className="payment-method-mark">{tone === 'vodafone' ? 'V' : tone === 'instapay' ? 'IP' : 'COD'}</span>
    <span><strong>{label}</strong><small>{detail}</small></span><i className="payment-method-radio" />
  </button>;
}

function PaymentInstructions({ method, config, subtotal, transactionRef, setTransactionRef, receipt, setReceipt, uploadError, setUploadError }) {
  if (method === 'cod') return <div className="payment-instructions"><p>Pay the courier in cash when your Y&amp;D order arrives.</p><span className="payment-status-note">Your order starts as Pending Payment until delivery.</span></div>;
  const vodafone = method === 'vodafone';
  const detail = vodafone ? config.vodafoneCashNumber : config.instapayHandle;
  const configured = Boolean(detail);
  return <div className="payment-instructions">
    <div className="payment-instruction-head"><span>{vodafone ? 'Vodafone Cash transfer' : 'InstaPay transfer'}</span><b>{formatPrice(subtotal)}</b></div>
    {!configured ? <div className="payment-config-warning">This payment method is awaiting merchant configuration. An administrator must add the official receiving details before customers can submit an order.</div> : <div className="payment-detail-list">
      <div><span>{vodafone ? 'Receiving wallet' : 'Receiving account'}</span><strong>{detail}</strong><button type="button" onClick={() => navigator.clipboard?.writeText(detail)}>Copy</button></div>
      {!vodafone && <div><span>Account name</span><strong>{config.instapayAccountName || 'Not configured'}</strong>{config.instapayAccountName && <button type="button" onClick={() => navigator.clipboard?.writeText(config.instapayAccountName)}>Copy</button>}</div>}
    </div>}
    <p className="payment-howto">{vodafone ? 'Open Vodafone Cash, choose Send Money, enter the receiving wallet, and transfer the exact amount shown above.' : 'Open InstaPay, choose Send Money, enter the receiving account details, and transfer the exact amount shown above.'}</p>
    <label className="receipt-field">Transaction reference
      <input required value={transactionRef} onChange={(event) => setTransactionRef(event.target.value)} placeholder="Enter the transfer reference" />
    </label>
    <label className="receipt-field">Payment confirmation
      <input required type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={async (event) => {
        setUploadError('');
        try { setReceipt(await readEvidence(event.target.files?.[0])); } catch (error) { setReceipt(null); setUploadError(error.message); }
      }} />
      <small>JPG, PNG, WebP or PDF · max 5 MB</small>
    </label>
    {uploadError && <span className="form-error">{uploadError}</span>}
    <span className="payment-status-note">Uploading evidence does not mark the order as paid. Y&amp;D will review it manually.</span>
  </div>;
}

function CheckoutModal({ bag, subtotal, onClose, onComplete }) {
  const [complete, setComplete] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewData, setReviewData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('cod');
  const [transactionRef, setTransactionRef] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [uploadError, setUploadError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [paymentConfig] = useState(readPaymentConfig);
  const [submittedStatus, setSubmittedStatus] = useState('Pending Payment');
  const { closing, close } = useExitClose(onClose);
  const dialogRef = useDialogFocus(true, close);
  const orderNumber = useMemo(() => `YD-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`, []);
  const submitted = useRef(false);
  function submit(event) {
    event.preventDefault();
    if (submitted.current) return;
    if (!reviewing) {
      if (!event.currentTarget.reportValidity()) return;
      const values = new FormData(event.currentTarget);
      setReviewData({
        email: values.get('email'),
        name: `${values.get('firstName')} ${values.get('lastName')}`,
        address: `${values.get('address')}, ${values.get('city')} ${values.get('postalCode')}, ${values.get('country')}`,
      });
      setReviewing(true);
      return;
    }
    if (paymentMethod !== 'cod' && (!paymentConfig[paymentMethod === 'vodafone' ? 'vodafoneCashNumber' : 'instapayHandle'] || !receipt || !transactionRef.trim())) {
      setSubmitError('Add the configured receiving details, transaction reference, and payment confirmation before submitting.');
      return;
    }
    setLoading(true);
    submitted.current = true;
    const form = new FormData(event.currentTarget);
    const order = {
      orderNumber,
      customer: { email: form.get('email'), firstName: form.get('firstName'), lastName: form.get('lastName'), address: form.get('address'), city: form.get('city'), postalCode: form.get('postalCode'), country: form.get('country') },
      items: bag,
      total: subtotal,
      paymentMethod: PAYMENT_METHODS[paymentMethod],
      paymentStatus: paymentMethod === 'cod' ? 'Pending Payment' : 'Payment Submitted',
      transactionRef: transactionRef.trim() || '',
      evidence: receipt,
      createdAt: new Date().toISOString(),
    };
    window.setTimeout(() => {
      saveOrder(order);
      setSubmittedStatus(order.paymentStatus);
      setLoading(false);
      setComplete(true);
      onComplete(order);
    }, 450);
  }
  return <div className={`overlay-root checkout-root ${closing ? 'is-closing' : ''}`} role="dialog" aria-modal="true" aria-label="Checkout"><button className="overlay-backdrop" tabIndex="-1" onClick={close} aria-label="Close checkout" /><div className="checkout-modal" ref={dialogRef}><button className="panel-close" onClick={close} aria-label="Close"><Icon name="close" size={20} /></button>{complete ? <div className="order-confirmation"><span className="success-mark">✓</span><p className="eyebrow">Order received</p><h2>Thank you for<br /><em>choosing Y&amp;D.</em></h2><p>{submittedStatus === 'Payment Submitted' ? 'Your payment evidence is with our team for review. We will confirm your order after verification.' : 'Your fragrance is being prepared with care.'}</p><span className="order-number">Order {orderNumber} · {submittedStatus}</span><button className="text-link dark-link" onClick={close}>Return to the house <Icon name="arrow" size={16} /></button></div> : <div className="checkout-grid"><div className="checkout-form-column"><div className="checkout-head"><p className="eyebrow">Y&amp;D / Secure checkout</p><h2>Make it<br /><em>yours.</em></h2></div><form className="checkout-form" onSubmit={submit}><div className="checkout-step"><span>01</span><div><h3>Contact</h3><label>Email address<input required name="email" type="email" autoComplete="email" placeholder="you@example.com" /></label></div></div><div className="checkout-step"><span>02</span><div><h3>Delivery</h3><div className="field-row"><label>First name<input required name="firstName" autoComplete="given-name" placeholder="First name" /></label><label>Last name<input required name="lastName" autoComplete="family-name" placeholder="Last name" /></label></div><label>Address<input required name="address" autoComplete="street-address" placeholder="Street address" /></label><div className="field-row"><label>City<input required name="city" autoComplete="address-level2" placeholder="City" /></label><label>Postal code<input required name="postalCode" autoComplete="postal-code" inputMode="numeric" placeholder="11511" /></label></div><label>Country<select name="country" autoComplete="country" defaultValue="Egypt"><option>Egypt</option><option>United States</option><option>United Kingdom</option><option>France</option></select></label></div></div><div className="checkout-step"><span>03</span><div><h3>Payment</h3><div className="payment-methods"><PaymentMethodCard tone="cod" method="cod" label="Cash on Delivery" detail="Pay when your order arrives" selected={paymentMethod === 'cod'} onSelect={() => { setPaymentMethod('cod'); setSubmitError(''); }} /><PaymentMethodCard tone="vodafone" method="vodafone" label="Vodafone Cash" detail="Transfer securely from your wallet" selected={paymentMethod === 'vodafone'} onSelect={() => { setPaymentMethod('vodafone'); setSubmitError(''); }} /><PaymentMethodCard tone="instapay" method="instapay" label="InstaPay" detail="Instant bank transfer in Egypt" selected={paymentMethod === 'instapay'} onSelect={() => { setPaymentMethod('instapay'); setSubmitError(''); }} /></div><PaymentInstructions method={paymentMethod} config={paymentConfig} subtotal={subtotal} transactionRef={transactionRef} setTransactionRef={setTransactionRef} receipt={receipt} setReceipt={setReceipt} uploadError={uploadError} setUploadError={setUploadError} /></div></div>{submitError && <div className="form-error" role="alert">{submitError}</div>}{reviewing && <section className="checkout-review" aria-live="polite"><p className="eyebrow">Review / Before you place the order</p><strong>{reviewData?.name} · {reviewData?.email}</strong><span>{reviewData?.address}</span><strong>{paymentMethod === 'cod' ? 'Cash on Delivery' : PAYMENT_METHODS[paymentMethod]}</strong><span>{bag.reduce((sum, item) => sum + item.quantity, 0)} items · {formatPrice(subtotal)}</span><p>Shipping is confirmed with your order. Check your details and payment selection before confirming.</p><button type="button" className="text-link dark-link" onClick={() => setReviewing(false)}>Edit details</button></section>}<Button type="submit" variant="dark">{loading ? 'Preparing your order…' : reviewing ? `Confirm order · ${formatPrice(subtotal)}` : 'Review order'} <Icon name="arrow" size={16} /></Button></form></div><div className="checkout-summary"><p className="eyebrow">Your selection</p><div className="checkout-summary-items">{bag.map((item) => <div key={`${item.id}-${item.size}`}><div className="summary-thumb" role="img" aria-label={`${item.name} fragrance bottle`} style={{ backgroundImage: `url(${item.image})` }} /><span><strong>{item.name}</strong><small>{item.size} · Qty {item.quantity}</small></span><b>{formatPrice(item.price * item.quantity)}</b></div>)}</div><div className="summary-totals"><span>Subtotal <b>{formatPrice(subtotal)}</b></span><span>Shipping <b>Calculated at checkout</b></span><span className="total-line">Total <b>{formatPrice(subtotal)}</b></span></div><p className="secure-note">Payment details are stored with your order for review.</p></div></div>}</div></div>;
}

function AdminDashboard() {
  const [config, setConfig] = useState(readPaymentConfig);
  const [orders, setOrders] = useState(readOrders);
  const [saved, setSaved] = useState(false);
  const [selectedEvidence, setSelectedEvidence] = useState(null);
  const refresh = () => setOrders(readOrders());
  function saveSettings(event) {
    event.preventDefault();
    setConfig(savePaymentConfig(config));
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2200);
  }
  return <main className="admin-page section-cream">
    <div className="admin-head"><div><p className="eyebrow">Y&amp;D / Operations</p><h1>Payment<br /><em>review.</em></h1><p>Configure receiving details and manually verify submitted payment evidence.</p></div><button className="text-link dark-link" onClick={() => { window.location.hash = ''; }}>Return to the house <Icon name="arrow" size={16} /></button></div>
    <div className="admin-grid">
      <section className="admin-card"><p className="eyebrow">01 / Merchant settings</p><h2>Receiving details</h2><p className="admin-note">Only enter official business details. These values are not invented by the storefront.</p><form className="admin-form" onSubmit={saveSettings}><label>Vodafone Cash wallet<input value={config.vodafoneCashNumber} onChange={(event) => setConfig({ ...config, vodafoneCashNumber: event.target.value })} placeholder="Configure wallet number" inputMode="tel" /></label><label>InstaPay account / handle<input value={config.instapayHandle} onChange={(event) => setConfig({ ...config, instapayHandle: event.target.value })} placeholder="Configure InstaPay details" /></label><label>InstaPay account name<input value={config.instapayAccountName} onChange={(event) => setConfig({ ...config, instapayAccountName: event.target.value })} placeholder="Configure account name" /></label><Button type="submit" variant="dark">{saved ? 'Settings saved' : 'Save receiving details'} <Icon name="arrow" size={16} /></Button></form><p className="admin-security-note">For production, connect these fields and evidence storage to an authenticated server. This frontend fallback keeps the current no-backend architecture functional without exposing API keys.</p></section>
      <section className="admin-card admin-orders"><div className="admin-orders-head"><div><p className="eyebrow">02 / Orders</p><h2>Payment queue</h2></div><button className="admin-refresh" onClick={refresh}>Refresh</button></div>{orders.length === 0 ? <div className="admin-empty">No orders have been submitted yet.</div> : <div className="admin-order-list">{orders.map((order) => <article className="admin-order" key={order.orderNumber}><div className="admin-order-top"><div><strong>{order.orderNumber}</strong><span>{order.customer?.email} · {order.paymentMethod}</span></div><select value={order.paymentStatus} onChange={(event) => { updateOrderStatus(order.orderNumber, event.target.value); refresh(); }} aria-label={`Payment status for ${order.orderNumber}`}>{PAYMENT_STATUSES.map((status) => <option key={status}>{status}</option>)}</select></div><div className="admin-order-meta"><span>{formatPrice(order.total)}</span><span>Ref: {order.transactionRef || '—'}</span>{order.evidence ? <button className="admin-evidence-button" onClick={() => setSelectedEvidence(order.evidence)}>View evidence</button> : <span>No upload</span>}</div></article>)}</div>}</section>
    </div>
    {selectedEvidence && <div className="evidence-viewer" role="dialog" aria-modal="true"><button className="overlay-backdrop" onClick={() => setSelectedEvidence(null)} aria-label="Close evidence" /><div className="evidence-card"><button className="panel-close" onClick={() => setSelectedEvidence(null)} aria-label="Close"><Icon name="close" size={20} /></button><p className="eyebrow">Payment evidence</p><h2>{selectedEvidence.name}</h2>{selectedEvidence.type === 'application/pdf' ? <iframe title="Payment receipt" src={selectedEvidence.dataUrl} /> : <img src={selectedEvidence.dataUrl} alt="Uploaded payment receipt" />}<a className="text-link dark-link" href={selectedEvidence.dataUrl} download={selectedEvidence.name}>Download evidence <Icon name="arrow" size={16} /></a></div></div>}
  </main>;
}

function Footer({ onNavigate }) {
  return <footer className="site-footer"><div className="footer-top"><div><Logo light onHome={() => onNavigate('home')} /><p className="footer-tagline">Fragrance for the<br /><em>afterglow.</em></p></div><div className="footer-links"><div><span>Explore</span><button onClick={() => onNavigate('collection')}>Collection</button><button onClick={() => onNavigate('story')}>The house</button><button onClick={() => onNavigate('contact')}>Contact</button></div><div><span>Visit</span><p>Egypt<br />Online orders</p><p>Every day / Online</p></div><div><span>Follow</span><a href="https://instagram.com" target="_blank" rel="noreferrer">Instagram</a><a href="mailto:hello@ydfragrances.com">Correspondence</a><button className="footer-admin-link" onClick={() => onNavigate('admin')}>Payment operations</button></div></div></div><div className="footer-bottom"><span>© 2026 Y&amp;D Fragrances</span><span>Independent fragrance house</span><a className="footer-credit" href="https://loayeldin-profolio.vercel.app" target="_blank" rel="noreferrer">Powered by Loay Eldin</a><button onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>Back to top <Icon name="arrowUp" size={14} /></button></div></footer>;
}

function pageFromLocation() {
  const hash = window.location.hash.replace('#', '');
  return ['collection', 'story', 'contact', 'admin'].includes(hash) ? hash : 'home';
}

function App() {
  const [page, setPage] = useState(pageFromLocation);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [bagOpen, setBagOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [toastProduct, setToastProduct] = useState(null);
  const [bag, setBag] = useState(() => {
    try { return JSON.parse(localStorage.getItem('yd-bag') || '[]'); } catch { return []; }
  });
  const bagCount = bag.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = useMemo(() => bag.reduce((sum, item) => sum + item.price * item.quantity, 0), [bag]);

  useEffect(() => { localStorage.setItem('yd-bag', JSON.stringify(bag)); }, [bag]);
  useEffect(() => {
    document.body.classList.toggle('no-scroll', Boolean(selectedProduct || bagOpen || checkoutOpen || menuOpen));
    return () => document.body.classList.remove('no-scroll');
  }, [selectedProduct, bagOpen, checkoutOpen, menuOpen]);
  useEffect(() => { if (!toast) return undefined; const timer = window.setTimeout(() => { setToast(''); setToastProduct(null); }, 4200); return () => window.clearTimeout(timer); }, [toast]);
  useEffect(() => {
    function syncPage() {
      setPage(pageFromLocation());
      setMenuOpen(false);
      setSelectedProduct(null);
      setBagOpen(false);
      setCheckoutOpen(false);
    }
    window.addEventListener('popstate', syncPage);
    window.addEventListener('hashchange', syncPage);
    return () => {
      window.removeEventListener('popstate', syncPage);
      window.removeEventListener('hashchange', syncPage);
    };
  }, []);
  useEffect(() => {
    if (!menuOpen) return undefined;
    function closeMenu(event) {
      if (event.key === 'Escape') setMenuOpen(false);
    }
    document.addEventListener('keydown', closeMenu);
    return () => document.removeEventListener('keydown', closeMenu);
  }, [menuOpen]);

  function navigate(nextPage) {
    const nextHash = nextPage === 'home' ? '' : `#${nextPage}`;
    if (window.location.hash !== nextHash) window.history.pushState({ page: nextPage }, '', `${window.location.pathname}${nextHash}`);
    setPage(nextPage);
    setMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function addToBag(product, size = product.size, quantity = 1) {
    const selectedProduct = { ...product, price: SIZE_PRICES[size] || product.price };
    setBag((current) => {
      const match = current.find((item) => item.id === product.id && item.size === size);
      if (match) return current.map((item) => item === match ? { ...item, quantity: item.quantity + quantity } : item);
      return [...current, { ...selectedProduct, size, quantity }];
    });
    setToast(`${product.name} added to your bag`);
    setToastProduct({ ...selectedProduct, size, quantity });
  }

  function updateBag(id, size, quantity) {
    setBag((current) => quantity <= 0 ? current.filter((item) => !(item.id === id && item.size === size)) : current.map((item) => item.id === id && item.size === size ? { ...item, quantity } : item));
  }

  function removeFromBag(id, size) { setBag((current) => current.filter((item) => !(item.id === id && item.size === size))); }

  function changeBagSize(item, nextSize) {
    if (item.size === nextSize) return;
    const nextPrice = SIZE_PRICES[nextSize] || item.price;
    setBag((current) => {
      const remaining = current.filter((entry) => !(entry.id === item.id && entry.size === item.size));
      const match = remaining.find((entry) => entry.id === item.id && entry.size === nextSize);
      return match
        ? remaining.map((entry) => entry === match ? { ...entry, quantity: entry.quantity + item.quantity } : entry)
        : [...remaining, { ...item, size: nextSize, price: nextPrice }];
    });
    setToast(`${item.name} updated to ${nextSize}`);
    setToastProduct({ ...item, size: nextSize, price: nextPrice });
  }

  return <div className="app-shell"><SiteNav page={page} onNavigate={navigate} bagCount={bagCount} onBagOpen={() => setBagOpen(true)} menuOpen={menuOpen} setMenuOpen={setMenuOpen} />
    <div className="page-shell" key={page}>
      {page === 'home' && <Home onNavigate={navigate} onOpenProduct={setSelectedProduct} onAddToBag={addToBag} />}
      {page === 'collection' && <Collection onOpenProduct={setSelectedProduct} onAddToBag={addToBag} />}
      {page === 'story' && <Story onNavigate={navigate} />}
      {page === 'contact' && <Contact />}
      {page === 'admin' && <AdminDashboard />}
    </div>
    <Footer onNavigate={navigate} />
    {selectedProduct && <ProductPanel product={selectedProduct} onClose={() => setSelectedProduct(null)} onAdd={addToBag} />}
    {bagOpen && <BagDrawer bag={bag} subtotal={subtotal} onClose={() => setBagOpen(false)} onUpdate={updateBag} onRemove={removeFromBag} onChangeSize={changeBagSize} onCheckout={() => { setBagOpen(false); setCheckoutOpen(true); }} />}
    {checkoutOpen && <CheckoutModal bag={bag} subtotal={subtotal} onClose={() => setCheckoutOpen(false)} onComplete={() => setBag([])} />}
    {toast && <div className="toast" role="status">{toastProduct && <img className="toast-product-image" src={toastProduct.image} alt="" /> }<span className="toast-copy"><strong>{toast}</strong>{toastProduct && <small>{toastProduct.size} · Qty {toastProduct.quantity}</small>}</span><button onClick={() => setBagOpen(true)}>View bag</button><button className="toast-continue" onClick={() => { setToast(''); setToastProduct(null); }}>Continue shopping</button></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
