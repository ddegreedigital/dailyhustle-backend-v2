const { flagSubmissions } = require("../utils/reviewFlags");

describe("repeat entries on Special Tasks", () => {
  const p = (id, user, src) => ({ _id: id, user_id: user, src });
  it("flags the same proof sent twice by one worker", () => {
    const f = flagSubmissions([p("a", "w1", "Ada Okafor 1234"), p("b", "w1", "Ada Okafor 1234"), p("c", "w1", "Bola Ade 9876")]);
    expect(f.get("a")).toContain("Same proof sent twice by this worker");
    expect(f.get("b")).toContain("Same proof sent twice by this worker");
    expect(f.get("c")).toEqual([]);
  });
  it("still flags the same proof from two workers", () => {
    const f = flagSubmissions([p("a", "w1", "x proof"), p("b", "w2", "x proof")]);
    expect(f.get("a")).toEqual(["Same proof as another worker"]);
  });
});
