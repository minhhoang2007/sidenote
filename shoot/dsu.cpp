#include <bits/stdc++.h>
using namespace std;
/* Union find
   with rollback */
struct DSU {
    vector<int> p, sz;
    DSU(int n) : p(n), sz(n, 1) { iota(p.begin(), p.end(), 0); }
    int find(int x) { return p[x] == x ? x : find(p[x]); }
};
