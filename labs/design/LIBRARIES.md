# Everything you can use to make things move

The kit, GSAP with all its plugins, and Motion can be used freely, alone or mixed. Pick by the effect you want, not by a ranking. All of it is free to use; GSAP's plugins come with the `gsap` package.

For the exact API, use the official sources instead of memory: the skills `gsap-core`, `gsap-timeline`, `gsap-scrolltrigger`, `gsap-plugins`, `gsap-react`, `gsap-frameworks`, `gsap-utils`, `gsap-performance`, and the skill `motion` with the `motion` MCP server (docs search).

## What is possible

| Effect | GSAP | Motion | Kit or CSS |
|---|---|---|---|
| Appear on scroll | `ScrollTrigger`, `batch` | `inView`, `whileInView` | by itself, or `data-reveal` |
| Pinned scenes, scroll-driven stories, sideways scroll | `ScrollTrigger` with `pin`, `scrub`, `snap` | `scroll`, `useScroll` | `position: sticky` |
| Parallax, smooth scrolling | `ScrollSmoother`, `scrub` | `useScroll` with `useTransform` | |
| Letters, words, lines | `SplitText`, `ScrambleText`, `TextPlugin` | `stagger` | `Site.type` |
| Long sequences | `timeline` | `animate` with a list of steps | |
| Move from one layout to another | `Flip` | `layout`, `layoutId`, `LayoutGroup` | `Site.resize` |
| Elements that leave, page changes | `Flip` | `AnimatePresence`, `animateView` | view transitions, `Site.leave` |
| Drag, throw, reorder | `Draggable` with `InertiaPlugin` | `drag`, `Reorder` | |
| Touch, wheel, swipe | `Observer` | `press`, `hover`, `whileTap`, `whileHover` | `:active`, `:hover` |
| Springs, bounce, wiggle | `CustomBounce`, `CustomWiggle`, `EasePack` | `spring`, `useSpring` | |
| Lines drawing, shapes morphing, along a path | `DrawSVG`, `MorphSVG`, `MotionPath` | `pathLength`, `offsetDistance` | |
| Falling, exploding, gravity | `Physics2D`, `PhysicsProps` | | |
| Numbers counting | a tween on an object | `animate(0, 100, { onUpdate })` | |
| 3D and canvas | tweens on any object | `animate` on any object | |

Motion+ (paid) adds premium examples, CSS spring generation, the transition editor and the performance audit. Nothing above needs it.

## Making it feel related, if you want that

`Site.motion(intent)` gives the kit's own values in the form both libraries take: `seconds`, `curve`, `distance`. Intents: `enter`, `exit`, `replace`, `feedback`, `emphasize`, `attention`.

```js
const { seconds, curve } = window.Site.motion('enter');
gsap.registerPlugin(CustomEase);
gsap.defaults({ duration: seconds, ease: CustomEase.create('enter', curve.join()) });   // GSAP
animate(node, { opacity: [0, 1] }, { duration: seconds, ease: curve });                 // Motion
```

Good for the small, everyday movement of a site. A signature effect can have its own timing, springs or bounce.

## Putting it together

- **Take a part over with `data-free`.** The kit already moves the hero, `lead`, `tile`, `card`, `lines li`, `facts > div`, `edge`, `night` and `[data-reveal]`. On an element with `data-free`, and everything in it, only your animation runs. On `<html>` the kit's page movement is off everywhere, which is what smooth scrolling (`ScrollSmoother`) needs.
- **Two libraries on one page work.** Two of them on the same property of the same element fight, so let one own each element.
- **Script order**: `site.js`, libraries, your scripts, `motion.js` last.
- **`ScrollSmoother` moves the page with a transform.** Put the header outside its wrapper.
- **Reduced motion**: `gsap.matchMedia()`, `MotionConfig reducedMotion="user"`, or `Site.calm.matches`. The content must still be there without the effect.

## Examples to start from

### GSAP: a scene pinned to the scroll

On small screens and under reduced motion the steps are simply a list.

```html
<section aria-labelledby="h-story"><div class="wrap">
  <div class="story" id="story">
    <h2 class="t-headline-lg strong" id="h-story">…</h2>
    <ol class="steps t-title-lg"><li class="step">…</li><li class="step">…</li><li class="step">…</li></ol>
  </div>
</div></section>
```

```css
.story { display: grid; gap: var(--spacing-stack-lg); justify-items: center; text-align: center; }
.steps { display: grid; gap: var(--spacing-stack-md); }
.is-scene .step { grid-area: 1 / 1; }
```

```js
const { $, $$, motion } = window.Site;
const { seconds, curve, distance } = motion('replace');
const HOLD = 1;

gsap.registerPlugin(ScrollTrigger, CustomEase);
gsap.defaults({ duration: seconds, ease: CustomEase.create('replace', curve.join()) });

gsap.matchMedia().add('(min-width: 1024px) and (prefers-reduced-motion: no-preference)', () => {
  const story = $('#story');
  const steps = $$('.step', story);
  story.classList.add('is-scene');
  gsap.set(steps.slice(1), { opacity: 0, y: distance });
  const scene = gsap.timeline({ scrollTrigger: { trigger: story, start: 'center center', end: () => `+=${innerHeight * steps.length}`, pin: true, scrub: true } });
  steps.slice(1).forEach((step, at) => {
    scene.to(steps[at], { opacity: 0, y: -distance }, `+=${HOLD}`).to(step, { opacity: 1, y: 0 });
  });
  scene.to({}, { duration: HOLD });
  return () => story.classList.remove('is-scene');
});
```

### Motion: React

This wrapper gives every animation below it the kit's duration and curve. Leave it out, or set `transition` on a component, for springs and anything else.

```jsx
'use client';
import { useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';

export function DesignMotion({ children }) {
  const [transition, setTransition] = useState();
  useEffect(() => {
    import('../design/site.js').then(() => {
      const { seconds, curve } = window.Site.motion('enter');
      setTransition({ duration: seconds, ease: curve });
    });
  }, []);
  return <MotionConfig reducedMotion="user" transition={transition}>{children}</MotionConfig>;
}
```

```jsx
'use client';
import { AnimatePresence, motion } from 'motion/react';

export function Tasks({ tasks, onRemove }) {
  return (
    <ul className="rows">
      <AnimatePresence initial={false}>
        {tasks.map((task) => (
          <motion.li key={task.id} layout initial={{ opacity: 0, y: 'var(--motion-enter-distance)' }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <span>{task.name}</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onRemove(task.id)}>Hapus</button>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}
```
