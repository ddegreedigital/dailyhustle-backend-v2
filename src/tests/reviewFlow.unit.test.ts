const reviewFlow = require("../utils/reviewFlow");

describe("Open and Closed reviews", () => {
  test("Open reviews ask workers to write their own; Closed give them a text", () => {
    expect(reviewFlow.stepsFor({ review_type: "Open" })).toContain("Write your own review");
    expect(reviewFlow.stepsFor({ review_type: "Open" })).not.toContain("Copy your review text");
    expect(reviewFlow.stepsFor({ review_type: "Closed" })).toEqual(
      expect.arrayContaining(["Copy your review text", "Post it exactly as given"])
    );
    expect(reviewFlow.kind({})).toBe("Open");
    expect(reviewFlow.kind({ review_type: "CLOSED" })).toBe("Closed");
  });

  test("each worker gets a text nobody else holds", () => {
    const opts = ["A", "B", "C"];
    expect(reviewFlow.nextOption(opts, [])).toBe("A");
    expect(reviewFlow.nextOption(opts, ["A", "C"])).toBe("B");
    expect(reviewFlow.nextOption(opts, ["A", "B", "C"])).toBeNull();
    expect(reviewFlow.nextOption(["", "B"], [])).toBe("B");
  });
});

describe("review usage", () => {
  const { usage } = require("../utils/reviewFlow");

  test("shows where each review stands and whether reviews match workers", () => {
    const task = { closed_review_options: ["A", "B", "C", "D"], slots: { max: 4 } };
    const u = usage(task, [
      { closed_review_option: "A", approval_status: "pending", submission_progress: "STARTED" },
      { closed_review_option: "B", approval_status: "pending", submission_progress: "UPLOADED_PROOF" },
      { closed_review_option: "C", approval_status: "approved", submission_progress: "UPLOADED_PROOF" },
      { closed_review_option: "D", approval_status: "expired", submission_progress: "STARTED" },
    ]);
    expect(u.match).toBe(true);
    expect(u.list.map((x: { state: string }) => x.state)).toEqual([
      "With a worker",
      "Sent, waiting for review",
      "Approved",
      "Not given out yet",
    ]);
    expect([u.given, u.left]).toEqual([3, 1]);
    expect(usage({ closed_review_options: ["A"], slots: { max: 3 } }, []).match).toBe(false);
  });
});
