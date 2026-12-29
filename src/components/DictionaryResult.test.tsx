import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DictionaryResult } from "./DictionaryResult";

const entry = {
  lemma: "charge",
  phonetic: "",
  meanings: [],
  collocations: [],
  tip: "",
};
const local = { lang: "en-US", localService: true };
const remote = { lang: "en-GB", localService: false };
function voices(available: (typeof local)[]) {
  const speak = vi.fn(),
    cancel = vi.fn();
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => available,
    speak,
    cancel,
  });
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(public text: string) {}
    },
  );
  return { speak, cancel };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("朗读使用原文语言的本地语音，关闭词典时停止", () => {
  const { speak, cancel } = voices([
    remote,
    { lang: "ja-JP", localService: true },
    local,
  ]);
  const view = render(
    <DictionaryResult
      word="charge"
      language="en"
      entry={entry}
      primary="收费"
    />,
  );
  fireEvent.click(screen.getByLabelText("朗读原词"));
  expect(speak).toHaveBeenCalledWith(
    expect.objectContaining({ voice: local, text: "charge", lang: "en-US" }),
  );
  expect(screen.getByLabelText("停止朗读")).toBeVisible();
  view.unmount();
  expect(cancel).toHaveBeenCalledOnce();
});

it("缺少对应本地语音时不使用在线语音", () => {
  const { speak } = voices([remote]);
  render(
    <DictionaryResult
      word="charge"
      language="en"
      entry={entry}
      primary="收费"
    />,
  );
  fireEvent.click(screen.getByLabelText("朗读原词"));
  expect(speak).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("没有可用的本地语音");
});

it("英式慢速朗读使用选中的本地语音，例句译文可以单独复制", () => {
  const uk = { lang: "en-GB", localService: true };
  const { speak } = voices([local, uk]);
  const onCopy = vi.fn();
  render(
    <DictionaryResult
      word="charge"
      language="en"
      entry={{
        ...entry,
        meanings: [
          {
            meaning: "收费",
            scenario: "消费",
            partOfSpeech: "动词",
            example: "They charge a fee.",
            exampleTranslation: "他们收取费用。",
          },
        ],
      }}
      primary="收费"
      onCopy={onCopy}
    />,
  );
  fireEvent.change(screen.getByLabelText("首选口音"), {
    target: { value: "en-GB" },
  });
  fireEvent.click(screen.getByTitle("切换朗读速度"));
  fireEvent.click(screen.getByLabelText("朗读例句 1"));
  expect(speak).toHaveBeenCalledWith(
    expect.objectContaining({
      voice: uk,
      rate: 0.75,
      text: "They charge a fee.",
    }),
  );
  fireEvent.click(screen.getByLabelText("复制例句译文 1"));
  expect(onCopy).toHaveBeenCalledWith({ exampleTranslation: 0 });
  localStorage.removeItem("dictionary-accent");
});
