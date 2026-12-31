import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import { BlackboardState } from "../blackboard/state.ts";
import { coderNode } from "../bots/coder.node.ts";
import { prdReviewerNode } from "../bots/prd-reviewer.node.ts";
import { qaDesignerNode } from "../bots/qa-designer.node.ts";
import { rdPlannerNode } from "../bots/rd-planner.node.ts";
import { reviewerNode } from "../bots/reviewer.node.ts";
import { routerNode } from "../bots/router.node.ts";
import { teamCollabNode } from "../bots/team-collab.node.ts";
import { verifierNode } from "../bots/verifier.node.ts";

/**
 * 构建黑板 + 合同网编排工作流：
 * - prd-review 模式      ：router -> prdReviewer -> END
 * - rd-pipeline 模式     ：router -> prdReviewer -> rdPlanner -> qaDesigner -> END
 * - review 模式          ：router -> reviewer -> END
 * - code-and-verify 模式 ：router -> coder -> verifier -> (PASS 或重试耗尽 ? END : coder)
 * - team-collab 模式     ：router -> teamCollab (平级 @ 邀请 + 硬熔断) -> END
 */
export function createBlackboardWorkflow() {
  const graph = new StateGraph(BlackboardState)
    .addNode("router", routerNode)
    .addNode("prdReviewer", prdReviewerNode)
    .addNode("rdPlanner", rdPlannerNode)
    .addNode("qaDesigner", qaDesignerNode)
    .addNode("reviewer", reviewerNode)
    .addNode("coder", coderNode)
    .addNode("verifier", verifierNode)
    .addNode("teamCollab", teamCollabNode)
    .addEdge(START, "router")
    .addConditionalEdges("router", (state) => {
      if (state.status === "FAILED" || !state.assignedBotId) {
        return END;
      }
      switch (state.taskType) {
        case "prd-review":
        case "rd-pipeline":
          return "prdReviewer";
        case "review":
          return "reviewer";
        case "code-and-verify":
          return "coder";
        case "team-collab":
          return "teamCollab";
      }
    })
    .addConditionalEdges("prdReviewer", (state) =>
      state.taskType === "rd-pipeline" ? "rdPlanner" : END,
    )
    .addEdge("rdPlanner", "qaDesigner")
    .addEdge("qaDesigner", END)
    .addEdge("reviewer", END)
    .addEdge("teamCollab", END)
    .addEdge("coder", "verifier")
    .addConditionalEdges("verifier", (state) =>
      state.verifyVerdict === "PASS" || state.attempt > state.maxRetries ? END : "coder",
    );

  // 开发期用内存 Checkpointer；生产环境可替换为 PostgresSaver
  return graph.compile({ checkpointer: new MemorySaver() });
}
