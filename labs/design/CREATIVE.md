# From a short request to a site with its own idea

"Make a website for a coffee shop" is a complete request. Everything it leaves open is yours to decide: the idea, the composition, the scenes, the movement, the words. Decide boldly and build it. Facts you don't have (name, prices, address, hours) become samples, marked once as samples where the visitor can see it.

When the user does describe what they want, that part is settled. Use these steps for the rest.

## 1. Look at the subject, not at websites

List ten concrete things from the world of this subject: objects, tools, papers, sounds, gestures, materials, places, a routine, a moment of the day, something only insiders know. The first three are what everyone thinks of. Look for the idea in the other seven.

## 2. Take the draw

`new.mjs` printed a draw: where to look from, a composition, a navigation, an ending, what drives the scene, a kind of colour. `node design/draw.mjs` deals another one. It is there because your first idea for a subject is also the first idea of every other session. The draw sends you somewhere else.

- Look at your ten things from the drawn angle before you think of an idea.
- Take the drawn navigation and ending as they are, and find out what they mean for this subject. A side rail that becomes a bottom bar on a phone, and a dark ending about closing time, are what comes out without a draw.
- Composition, scene and colour are a strong push. Swap one when the idea is clearly better for it, and say so in `CONCEPT.md`.
- What the user asked for always replaces the draw. If a drawn part really can't work here, deal again for that part.

## 3. Write three directions

First write down the obvious page, in one line: what anyone would build for this subject. It is usually "the customer puts something together and gets an order slip". That page is taken; none of the three directions may be it, or contain it as the main thing. Ordering can still be there, small.

All three start from the draw. They differ in the **idea**, not in colour or wording. Number them and make each of them good enough to build: which one it will be is drawn afterwards. Each one answers:

- **Idea**: one sentence. What is this page, if it isn't a page?
- **Composition**: how the visitor moves through it, screen by screen. Name the shape of each screen.
- **Signature scene**: the one moment someone would show a friend. What moves, what drives it (scroll, drag, pointer, time, typing), what it tells about the subject.
- **Way around**: what the navigation is in this world, and how the page ends. See step 5.
- **Voice**: how it talks, with one example line.
- **Colour**: taken from the subject, in large fields, light, or the objects themselves. Paper, rust, wet leaves, a neon sign. White is a choice too, when the idea needs quiet.

When all three are written, run `node design/draw.mjs pick` once and build that one. You would pick your favourite, and so would every other session. Take another one only when the picked direction leaves the visitor without something they came for, and say so in `CONCEPT.md`.

## 4. Write `design/CONCEPT.md`, before any markup

```markdown
# Concept: <name>
Draw: … (every line, and which one was swapped and why)
Obvious page, not built: …
Idea: …
Why only this subject: …
Screens: 1 … 2 … 3 … last … (shape, content, colour, what moves, how the idea shows here)
Navigation: … (what it is here, where it sits, what it does while scrolling, on a phone)
Ending: … (what the footer is here, what it leaves the visitor with)
Signature scene: … built with …
Echoes: two or three small places where the idea returns (a cursor, a divider, a button, an empty state)
Colour and type: what stays from the kit, what changes and why
Left out: the other two of the three directions, one line each
```

It takes a minute, and it lets a later session continue the same idea. If `CONCEPT.md` is already there, build on it.

## 5. Compose from the concept

Start from the empty `index.html`. Draw every screen from the idea first, then see whether a pattern of the kit already does it. Most sites need two or three patterns and several shapes of their own.

### Navigation and footer are scenes too

They are what people compare first, so a bar with name, links and a button above, and a line with small print below, makes any two sites look the same. Design both from the idea, as carefully as the first screen.

- **Navigation.** The draw gives the form. Ask what shows people the way in this world, and let that fill the form. A phone gets a version of the same form, not a bar at the bottom by habit.
- **Footer.** It is the last thing the visitor sees, so it is the end of the story. The draw gives the form; the idea gives what it shows. Contact and hours can live there, inside the picture.
- **Whatever the form**: links with readable names in a `<nav>`, reachable by Tab, showing where you are, within reach of a thumb on a phone, never on top of text while scrolling.
- **The theme switch is optional.** Leave it out, or put it where it means something, such as a lamp or the time of day.

`LIBRARIES.md` lists the effects. Build the signature scene fully; it deserves most of the effort. Around it, vary the tempo: a loud screen, then a quiet one.

The idea usually fades after the first screen, and the rest turns into headings and lists. So design the last screen second. Address, hours and prices belong inside the idea as well: hours as a day that darkens, a price list as the board on the wall, the address as the end of the route.

Draw what the idea needs with CSS, SVG or canvas. A shape that belongs to the subject and does something is worth more than a decoration.

## 6. Look at it, then test it

Take a screenshot of every screen at 1280 and 375 wide, halfway through the scenes too, and look at each one. Broken words, wrapped numbers, empty stretches and things covered by the header only show there. If you have no way to look, say so in your answer.

- **Swap**: put another business's name on it. If the page still works, the idea isn't in it yet. Go back to the first screen.
- **Outline**: write down the shape of every screen. If it reads "bar with links, heading and panel, centred heading with cards, dark box, list of facts, pastel ending, small print", it is the sample page again. Check the second half on its own as well. Recompose.
- **Edges**: cover everything but the navigation, then everything but the footer. Can you still tell which business this is?
- **Describe**: tell the site in one sentence without naming its colours. If the sentence is dull, so is the site.
- **On a phone**: the idea survives in a form that fits a thumb. It isn't just switched off.

## What makes it one of the user's sites

Not the composition. It is the handwriting: the type and its sizes, near-black text and main action, generous space, crisp corners and lines, the way things press, enter and settle. Keep most of that, and any composition will feel related.
