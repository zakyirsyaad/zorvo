# Concept: Zorvo Labs

Reading this as: a lab's home page for developers and people curious about its projects, in the
monochrome Zorvo brand seen through a magnifier, dial ENERGY 3 / RHYTHM 3 / MOTION 3.

Draw: from a material, very close up. Large things cut off by the edge. No fixed bar: links are
objects in the first screen, each part ends with a way on and a way back. Ending: the first screen
again, changed by what happened. Driven by scrolling. A dark room with one source of light.
Nothing was swapped.

Obvious page, not built: a dark page with the logo, "we build tools", and a grid of project cards.

Idea: the page is a display you stand too close to. The first thing you see is the Zorvo mark,
so close that you count its cells.
Scrolling steps back until you see that it was one screen all along.

Why only this subject: the mark is a prompt with a `_` cursor, so it is at home on a screen, and a prompt
waits for the next thing. The lab's work is public down to the source, so looking closer is also what it
asks of a visitor.

Order: the lab first (where it has built, its news; the owner's choice, 2027-01-03), then by field (the owner's choice, 2026-12-31): AI agents, Web3 & finance, Security, Games.
Each field opens with its name in cells, then its main projects with their pictures, then its smaller ones as a
list. MonAgent and AgentPay use blockchains too, but agents are who they are for, so they are under AI agents.
Nearly is a social network on BNB Chain, so it is under Web3. Games has no list until there is a second game.

Screens (each field's name comes before its first project, spelled out like screen 2):
1. The mark `>>_`, so close that the edge of the window cuts it. The heading sits in the dark under it.
2. A step back: the cells become "zorvo labs", wider than the window.
3. The networks we have built on. A board of cells types the name you point at, tap or scroll to, like a prompt.
   News: the board stays while the posts pass it, and rolls to the number of the one you are reading.
4. Zorvo. Four prompts run at once, then one is kept. Text left, picture cut off on the right.
5. Nervo. A price falls through a stop line and the order fills on the other chain. Text right.
6. Foundling. Bars rise inside a vault and stop at the cap. Picture above, text along the bottom.
7. Sealflare. A ring of jurors votes in secret, then shows the votes. Text right.
8. Monicard. Two boards of three cards; the lower three strike the front card and it goes out. Text left.
9. After Zorvo, Foundling and Sealflare: the smaller projects of that field, a dark panel that slides over the
   picture. It is only as tall as its list. On a wide screen the field's name glows dimly in the room above it.
10. The whole screen from across the room: the name, the five pictures, and the mark in the
   sixth place, a prompt with nothing typed yet.

Navigation: the four fields, News and the way to reach us are objects in the first screen: each has the
cursor of the mark, which fills up to a whole block when you point at it. Every part ends with a way on and a way back.
On a phone the list is a two-column block under the heading.

Ending: the first screen's mark, seen from far enough to know what it is: the prompt for the next project.
Contact lives there.

Signature scene: the step back from screen 1 to screen 2, built with a WebGL shader over one small bitmap.

Echoes: the cursor beside every link, the cursor after the last heading, the selection colour.

Colour and type: ink and paper from the brand brief. No other colour. An earlier version opened
on red, green and blue subpixels; it read as a test card and fought the brand, so it went (2026-12-30).
Instrument Sans and Geist Mono replace the kit's Inter and IBM Plex Mono, because the brand brief sets them
for everything called Zorvo. Always dark: it is a lit screen in a dark room.

Left out: (1) a machined plate with the names engraved in it, lit by a lamp that moves while you scroll;
(3) one keyboard with a key per project, seen from between the keys.

Facts: every sentence about a project comes from that project's public README, read on 2026-12-30.
The page doesn't call anything a hackathon project (the owner's choice, 2026-12-30). It says what a visitor
can check instead: the network, the package, the store listing. Warnings such as "not audited" stay. Not listed: private
repositories, forks, Sweep (the owner's choice, 2026-12-30), and tools that are not products of the lab.

## News and networks (2027-01-03)

The owner wants two things visitors can see: the ecosystems we have built on, and a post for each hackathon or
event. Considered: pages of their own for News, or one timeline on the home page. Chosen: pages, because each
post then has an address to share and room for photos.

Networks: the name with the network's own logo, in one colour (the owner's choice, 2027-01-03; names only before
that). The line that a name is not a partnership stays for that reason. The logos come from web3icons,
under MIT (`LICENSE-web3icons.txt`), and 0G's from its own documentation repository. Their shapes are not redrawn.
Split into main networks and test networks, which says how far the work got without a label on every row. A
project goes under a main network only when its contract answers there.

News: `news/index.html` and `news/<event>/index.html`. Each page opens with the one number that sums up the event
("1st", "1 day") in lit cells, stepping back once from too close, like the first screen. The facts stand beside
the story. This is the only place that says hackathon; the home page still calls nothing a hackathon project.

On the home page both were plain lists first. The owner found them dull (2027-01-03), and they were the only
parts that left the screen unused. Now each has a board (`board.js`, `boards.js`), and they are worked
differently on purpose: a network is picked, the news is read in order. Cells under the pointer light up and
fade. Without WebGL or JavaScript both are still lists with every link.

Facts in News: results come from the owner's public profile, the rest from the projects' READMEs and the
organisers' own pages. No placing is added without the owner. A photo goes in when there is a real one.

To add a post: copy the newest folder, change the text, the canonical address and the JSON-LD, then link it from
`news/index.html`, the post after it, `sitemap.xml`, and the News part of the home page.
