import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LandingPage } from "./LandingPage.js";

vi.mock("../hooks/useHashRouter.js", () => ({
  navigate: vi.fn(),
}));

describe("LandingPage 比較表セクション", () => {
  afterEach(() => {
    cleanup();
  });

  it("比較セクションの見出しが表示される", () => {
    render(<LandingPage />);
    expect(screen.getByText("内装工事会社に選ばれる理由")).toBeTruthy();
  });

  it("比較表ヘッダにLapoSiteが複数箇所に表示される（デスクトップ＋モバイル）", () => {
    render(<LandingPage />);
    const genbaHubHeaders = screen.getAllByText(/LapoSite/);
    expect(genbaHubHeaders.length).toBeGreaterThan(0);
  });

  it("内装工程テンプレの比較行が存在する（デスクトップ表・モバイルカード両対応）", () => {
    render(<LandingPage />);
    // デスクトップ表とモバイルカードの両方に出現するため getAllByText を使用
    const rows = screen.getAllByText("内装工程テンプレ（LGS/ボード/クロス/床）");
    expect(rows.length).toBeGreaterThan(0);
  });

  it("比較表に汎用ツールの価格目安が表示される", () => {
    render(<LandingPage />);
    // デスクトップ表とモバイルカードの両方に出現するため getAllByText を使用
    const priceItems = screen.getAllByText("¥36,000〜");
    expect(priceItems.length).toBeGreaterThan(0);
  });

  it("免責注釈が表示される", () => {
    render(<LandingPage />);
    const disclaimers = screen.getAllByText(/各社公開情報の概算/);
    expect(disclaimers.length).toBeGreaterThan(0);
  });
});

describe("LandingPage ヘッダーのセクションリンク", () => {
  afterEach(() => {
    cleanup();
  });

  it("「機能/比較/料金」クリックでハッシュルートを変えずセクションへスクロールする", async () => {
    const { fireEvent } = await import("@testing-library/react");
    render(<LandingPage />);
    const before = window.location.hash;
    for (const [label, id] of [
      ["機能", "features"],
      ["比較", "comparison"],
      ["料金", "pricing"],
    ] as const) {
      const section = document.getElementById(id);
      expect(section).toBeTruthy();
      const spy = vi.fn();
      (section as HTMLElement).scrollIntoView = spy;
      const link = screen.getAllByText(label).find((el) => el.tagName === "A");
      expect(link).toBeTruthy();
      fireEvent.click(link as HTMLElement);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(window.location.hash).toBe(before);
    }
  });
});
