# Dynamic programming on trees

A tree has no cycles, so once we pick a root, the answer for a vertex depends only on its children.

## Diameter

Let $d(v)$ be the longest downward path from $v$:

$$d(v) = \max_{u \in \text{ch}(v)} \left( d(u) + w(v,u) \right)$$

- [x] Prove correctness
- [ ] Try rerooting

| Step | Cost |
|---|---|
| DFS | $O(n)$ |
| Combine | $O(\deg v)$ |

```cpp
int dfs(int v, int p) {
    int best = 0;
    for (auto [u, w] : g[v]) if (u != p) best = max(best, dfs(u, v) + w);
    return best;
}
```

## Rerooting

Chuyển gốc từ $v$ sang $u$: bỏ đóng góp của $u$ rồi thêm phần còn lại. The value outside the subtree is $up(u)$.

### Why two maxima

If the best child of $v$ is $u$ itself, we need the second best.
