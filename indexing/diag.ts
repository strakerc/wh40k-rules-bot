// Temporary probe: can runners reach rapidingress.com, and how is the HTML built? Structure only, no page text.
for (const path of ["/robots.txt", "/40k-missions", "/40k-missions/battlefield-dominance", "/40k-missions/a-grievous-blow"]) {
  const res = await fetch(`https://rapidingress.com${path}`, { headers: { "user-agent": "wh40k-rules-bot (+https://github.com/strakerc/wh40k-rules-bot)" } });
  const html = await res.text();
  const count = (re: RegExp) => (html.match(re) ?? []).length;
  console.log(path, res.status, res.headers.get("content-type"), html.length, {
    nextData: html.includes("__NEXT_DATA__"), nextF: html.includes("self.__next_f"), main: count(/<main\b/g), article: count(/<article\b/g),
    h1: count(/<h1\b/g), h2: count(/<h2\b/g), h3: count(/<h3\b/g), li: count(/<li\b/g), p: count(/<p\b/g), scripts: count(/<script\b/g),
    jsonld: count(/application\/ld\+json/g), missionLinks: count(/href="\/40k-missions\/[a-z-]+"/g),
  });
  // Tag skeleton of the first heading area, with text replaced by its length.
  const i = html.indexOf("<h1");
  if (i >= 0) console.log(html.slice(i, i + 2500).replace(/>([^<]{1,})</g, (_, t) => `>[${t.length}]<`).replace(/class="[^"]*"/g, ""));
}
