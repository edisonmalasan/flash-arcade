import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Segmented } from "../components/Segmented.js";

it("identifies the selected Delivery Channel and keeps the controls out of form submission", () => {
  const html = renderToStaticMarkup(
    <Segmented
      label="Delivery Channel"
      options={["All", "Web", "Desktop", "Android"]}
      value="Desktop"
      onChange={() => {}}
    />,
  );
  expect(html).toContain('role="group" aria-label="Delivery Channel"');
  expect(html.match(/type="button"/g)).toHaveLength(4);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toContain('aria-pressed="true">Desktop</button>');
});

it("keeps the desired availability visible while an update is pending", () => {
  const html = renderToStaticMarkup(
    <Segmented
      label="Desired availability for FarmVille"
      options={["Online", "Maintenance", "Offline"]}
      value="Maintenance"
      onChange={() => {}}
      disabled
    />,
  );
  expect(html.match(/disabled=""/g)).toHaveLength(3);
  expect(html).toContain('aria-pressed="true">Maintenance</button>');
});
