import { readFile } from "node:fs/promises";
import { join } from "node:path";

const languages = [["zh", "zh-TW", "中文版本為準。"], ["en", "en", "The Traditional Chinese version prevails."],
  ["ja", "ja", "繁体字中国語版を正文とします。"], ["ko", "ko", "중국어 번체본이 우선합니다."]];
const escape = text => text.replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);

function render(markdown) {
  return markdown.trim().split(/\n\s*\n/).map(block => {
    const lines = block.split("\n").map(line => line.trim());
    if (lines[0].startsWith("## ")) return "<h3>" + escape(lines[0].slice(3)) + "</h3>";
    if (lines.every(line => line.startsWith("|"))) {
      const row = (line, tag) => "<tr>" + line.split("|").slice(1, -1)
        .map(cell => "<" + tag + ">" + escape(cell.trim()) + "</" + tag + ">").join("") + "</tr>";
      return '<div class="price-table"><table><thead>' + row(lines[0], "th") + "</thead><tbody>" +
        lines.slice(2).map(line => row(line, "td")).join("") + "</tbody></table></div>";
    }
    if (lines.every(line => /^\d+\. /.test(line))) {
      return '<ol start="' + Number.parseInt(lines[0], 10) + '">' +
        lines.map(line => "<li>" + escape(line.replace(/^\d+\. /, "")) + "</li>").join("") + "</ol>";
    }
    return "<p>" + escape(lines.join(" ")) + "</p>";
  }).join("\n");
}

export async function renderTerms(root, name = "terms") {
  return (await Promise.all(languages.map(async ([file, lang, notice]) =>
    '<div class="terms-language" lang="' + lang + '"><p>' + escape(notice) + "</p>" +
    render(await readFile(join(root, "assets", name + "-" + file + ".md"), "utf8")) + "</div>"))).join("\n");
}
