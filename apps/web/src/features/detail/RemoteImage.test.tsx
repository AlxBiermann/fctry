import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DETAIL_FIXTURES } from "./fixtures.ts";
import { remoteHost } from "./RemoteImage.tsx";
import { TicketTab } from "./TicketTab.tsx";

afterEach(cleanup);

function renderTicket(body: string) {
  const fixture = DETAIL_FIXTURES.find((entry) => entry.task.ticket !== null);
  if (fixture?.task.ticket == null) throw new Error("no fixture with a ticket");
  const task = { ...fixture.task, ticket: { ...fixture.task.ticket, body } };
  return render(<TicketTab task={task} />);
}

describe("remote images in a ticket", () => {
  it("knows a remote image by its http or https URL", () => {
    expect(remoteHost("https://pixel.example.com:8443/t.gif")).toBe("pixel.example.com:8443");
    expect(remoteHost("http://a.example/x.png")).toBe("a.example");
    expect(remoteHost("docs/shot.png")).toBeNull();
    expect(remoteHost("data:image/png;base64,AAAA")).toBeNull();
    expect(remoteHost(undefined)).toBeNull();
  });

  it("does not load a Markdown or HTML image from another server until the reader asks", async () => {
    const { container } = renderTicket(
      'Before ![chart](https://img.example/chart.png)\n\n<img src="https://pixel.example/t.gif" alt="">\n',
    );
    const first = await screen.findByRole("button", { name: "Load image from img.example" });
    expect(screen.getByRole("button", { name: "Load image from pixel.example" })).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();

    fireEvent.click(first);
    const images = Array.from(container.querySelectorAll("img"), (image) => image.src);
    expect(images).toEqual(["https://img.example/chart.png"]);
  });
});
