#!/usr/bin/env node
// Deals a random starting point for a new site:  node draw.mjs
// Picks which of the three directions to build:  node draw.mjs pick   (after writing them, or the choice isn't random)
// The same AI answers the same question with the same favourite, so the variety has to come from outside it.
import { randomInt } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const POOLS = {
  'Look from': [
    'the hour before opening', 'the hour after closing', 'one tool and the hand that holds it', 'a material, very close up',
    'a mistake almost every customer makes', 'a number everyone in this trade knows by heart', 'the person who is waiting', 'what is thrown away or left over',
    'the way there: street, door, first step inside', 'the papers: tickets, labels, lists, receipts', 'a season, or the weather', 'an argument insiders never settle',
    'what happens where customers cannot see it', 'the thing years later', 'the very first time someone comes', 'the smallest thing they sell or do',
  ],
  Composition: [
    'one object stays in place while everything around it changes', 'one long continuous surface, no visible sections', 'full-screen type, one thought per screen', 'a horizontal track',
    'a dense index or table is the first screen', 'large things cut off by the edge of the screen', 'a page that is operated instead of read', 'extreme scale: tiny next to huge',
    'the page fills up as you go', 'layers that slide over each other', 'two halves that run against each other', 'a scattered table of things to pick up',
    'a strict grid with one thing that breaks it', 'zooming: from far away to very close', 'a book or booklet with spreads',
  ],
  Navigation: [
    'a full-width row of very large words that stays at the top once you reach it; on a phone the row can be swiped', 'no fixed bar: the links are objects in the first screen, and each part ends with a way on and a way back',
    'one button in a corner that opens a full-screen scene with every part in it', 'the first screen is the table of contents; a small mark brings you back to it',
    'a sentence at the top in which some words are the links', 'one line at the top that names the part you are in; press it and the whole list unfolds',
    'tabs along the top edge, the open one attached to its part', 'a small floating dock, bottom centre, that opens wider when used',
    'the four corners: name, two links and the action, one in each', 'a tall header that is a scene of its own and folds into a slim bar',
    'doors at the edges: every part shows only the previous and the next one', 'a small map or drawing of the whole page, with your position in it',
    'a rail along one side', 'the name grows, shrinks or changes along the page and opens the links when pressed',
  ],
  Ending: [
    'the name, enormous, running off the edge', 'an object that holds what the visitor collected or chose', 'one single action filling the screen, the facts small below it', 'the route to the door',
    'the first screen again, changed by what happened', 'one sentence in very large type that holds hours and address', 'a dense last page with everything in small columns, like a newspaper', 'what is going on there right now, by the clock',
    'a drawing that is only finished here', 'something left to play with', 'the page lifts and the ending lies underneath it', 'almost nothing: a lot of space and one line',
  ],
  'The scene is driven by': [
    'scrolling', 'dragging', 'typing', 'the time of day', 'how near the pointer or finger is', 'pressing and holding', 'choosing, and seeing the consequence', 'comparing two things', 'waiting', 'drawing or tracing a line', 'sorting or stacking',
  ],
  Colour: [
    'light and airy, colour only in the objects', 'one saturated colour over whole screens', 'a dark room with one source of light', 'the natural colour of paper, wood, cloth or stone', 'two colours, hard against each other', 'the colour shifts slowly along the page', 'almost none, and one shock', 'many small colours on a calm ground',
  ],
};

const DIRECTIONS = 3;

export const draw = () => Object.entries(POOLS).map(([name, options]) => `${name}: ${options[randomInt(options.length)]}`);
const pick = () => `Build direction ${randomInt(DIRECTIONS) + 1}`;

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(process.argv[2] === 'pick' ? pick() : draw().join('\n'));
