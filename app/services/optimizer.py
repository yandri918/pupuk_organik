from typing import List, Tuple
from app.services.solid_fertilizer import ORGANIC_DATABASE, P_TO_P2O5, K_TO_K2O
from app.models.schemas import (
    SolidOptimizationRequest, SolidOptimizationResponse, OptimizedMaterial
)


def _project_capped_simplex(v: List[float], total: float, lo: float, hi: float) -> List[float]:
    """Exact Euclidean projection onto {u : sum(u) == total, lo <= u_i <= hi} via bisection."""
    low = min(x - hi for x in v)
    high = max(x - lo for x in v)

    for _ in range(64):
        mid = 0.5 * (low + high)
        s = 0.0
        for x in v:
            val = x - mid
            if val < lo:
                val = lo
            elif val > hi:
                val = hi
            s += val
        if s > total:
            low = mid
        else:
            high = mid

    tau = 0.5 * (low + high)
    out = []
    for x in v:
        val = x - tau
        if val < lo:
            val = lo
        elif val > hi:
            val = hi
        out.append(val)
    return out


def _solve_spg(
    c_per_kg_wet: List[float],
    n_per_kg_wet: List[float],
    p_per_kg_wet: List[float],
    k_per_kg_wet: List[float],
    target_weight: float,
    target_cn: float,
    priority: str,
    u_min: float,
    u_max: float,
) -> Tuple[List[float], bool]:
    """Spectral Projected Gradient (Barzilai-Borwein + non-monotone Armijo) on unit simplex."""
    n = len(c_per_kg_wet)
    eps_u = 1e-6 / target_weight
    inv_n = 1.0 / n

    def eval_fg(u: List[float]) -> Tuple[float, List[float], float]:
        c_bar = 0.0
        n_bar = 0.0
        for i in range(n):
            ui = u[i]
            c_bar += ui * c_per_kg_wet[i]
            n_bar += ui * n_per_kg_wet[i]

        denom = n_bar + eps_u
        cn = c_bar / denom
        rel = (cn - target_cn) / target_cn
        f_val = 10000.0 * rel * rel
        scale = (20000.0 * rel / target_cn) / denom

        grad = [scale * (c_per_kg_wet[i] - cn * n_per_kg_wet[i]) for i in range(n)]

        if priority == "high_n":
            p_sum = 0.0
            for i in range(n):
                p_sum += u[i] * n_per_kg_wet[i]
                grad[i] += -50.0 * n_per_kg_wet[i]
            f_val += -50.0 * p_sum
        elif priority == "high_p":
            p_sum = 0.0
            for i in range(n):
                p_sum += u[i] * p_per_kg_wet[i]
                grad[i] += -50.0 * p_per_kg_wet[i]
            f_val += -50.0 * p_sum
        elif priority == "high_k":
            p_sum = 0.0
            for i in range(n):
                p_sum += u[i] * k_per_kg_wet[i]
                grad[i] += -50.0 * k_per_kg_wet[i]
            f_val += -50.0 * p_sum
        else:
            p_sum = 0.0
            for i in range(n):
                diff = u[i] - inv_n
                p_sum += diff * diff
                grad[i] += 2.0 * diff
            f_val += p_sum

        return f_val, grad, cn

    u = [inv_n] * n
    f, g, cn = eval_fg(u)
    f_hist = [f]

    g_inf = max(abs(gi) for gi in g)
    alpha = min(1.0, 1.0 / (g_inf + 1e-12))
    alpha = min(1e6, max(1e-8, alpha))
    max_d = 1.0

    for _ in range(400):
        trial_v = [u[i] - alpha * g[i] for i in range(n)]
        u_proj = _project_capped_simplex(trial_v, 1.0, u_min, u_max)
        d = [u_proj[i] - u[i] for i in range(n)]
        max_d = max(abs(di) for di in d)
        if max_d < 1e-10:
            break

        gd = sum(g[i] * d[i] for i in range(n))
        f_ref = max(f_hist[-8:])

        t = 1.0
        accepted = False
        u_new = u
        f_new = f
        g_new = g
        cn_new = cn
        for _ in range(30):
            u_cand = [u[i] + t * d[i] for i in range(n)]
            f_cand, g_cand, cn_cand = eval_fg(u_cand)
            if f_cand <= f_ref + 1e-4 * t * gd:
                u_new, f_new, g_new, cn_new = u_cand, f_cand, g_cand, cn_cand
                accepted = True
                break
            t *= 0.5

        if not accepted:
            if f_cand < f:
                u_new, f_new, g_new, cn_new = u_cand, f_cand, g_cand, cn_cand
            else:
                break

        s = [u_new[i] - u[i] for i in range(n)]
        y = [g_new[i] - g[i] for i in range(n)]
        sts = sum(si * si for si in s)
        sty = sum(si * yi for si, yi in zip(s, y))

        u, f, g, cn = u_new, f_new, g_new, cn_new
        f_hist.append(f)

        if sty > 1e-18:
            alpha = min(1e6, max(1e-8, sts / sty))
        else:
            alpha = min(1e6, alpha * 2.0)

    u_sum = sum(max(0.0, ui) for ui in u)
    if u_sum > 0:
        weights = [(max(0.0, ui) / u_sum) * target_weight for ui in u]
    else:
        weights = [target_weight * inv_n] * n

    converged = (max_d < 1e-7) or (abs(cn - target_cn) <= 0.15)
    return weights, converged


def optimize_solid_formulation(req: SolidOptimizationRequest) -> SolidOptimizationResponse:
    target_weight = req.target_total_weight_kg
    target_cn = req.target_c_n_ratio
    avail = req.available_materials

    # Deduplicate and validate materials without silent substitution
    valid_materials = list(dict.fromkeys(m for m in avail if m in ORGANIC_DATABASE))
    if len(valid_materials) < 2:
        return SolidOptimizationResponse(
            target_total_weight_kg=target_weight,
            target_c_n_ratio=target_cn,
            estimated_achieved_c_n=0.0,
            estimated_npk="N/A",
            feasibility_status="Gagal: Minimal 2 bahan valid harus dipilih oleh pengguna.",
            materials=[],
            notes=[
                "Optimasi tidak dapat dijalankan karena bahan yang dipilih kurang dari 2 bahan valid dalam database.",
                "Silakan pilih minimal 2 bahan (misal 1 bahan sumber karbon dan 1 bahan sumber nitrogen)."
            ]
        )

    n_mats = len(valid_materials)

    # Extract Dry Matter fraction and elemental nutrient percentages per material
    dm_fractions: List[float] = []
    c_dw_vals: List[float] = []
    n_dw_vals: List[float] = []
    p_dw_vals: List[float] = []
    k_dw_vals: List[float] = []
    c_per_kg_wet: List[float] = []
    n_per_kg_wet: List[float] = []
    p_per_kg_wet: List[float] = []
    k_per_kg_wet: List[float] = []
    individual_cn: List[float] = []

    for m in valid_materials:
        mat = ORGANIC_DATABASE[m]
        dm = max(0.05, 1.0 - (mat["moisture_typical"] / 100.0))
        c_dw = mat["carbon"]
        n_dw = mat["n"]
        p_dw = mat["p"]
        k_dw = mat["k"]

        dm_fractions.append(dm)
        c_dw_vals.append(c_dw)
        n_dw_vals.append(n_dw)
        p_dw_vals.append(p_dw)
        k_dw_vals.append(k_dw)
        c_per_kg_wet.append(dm * (c_dw / 100.0))
        n_per_kg_wet.append(dm * (n_dw / 100.0))
        p_per_kg_wet.append(dm * (p_dw / 100.0))
        k_per_kg_wet.append(dm * (k_dw / 100.0))
        if c_dw > 0.0 or n_dw > 0.0:
            individual_cn.append(c_dw / max(0.01, n_dw))

    min_possible_cn = min(individual_cn) if individual_cn else 0.0
    max_possible_cn = max(individual_cn) if individual_cn else 0.0

    notes = []
    feasibility = "Optimal (Target C/N Tercapai)"

    # Check mathematical feasibility within the selected set
    if target_cn < min_possible_cn:
        feasibility = f"Terbatas: Target C/N ({target_cn:.1f}) di bawah batas terendah bahan terpilih ({min_possible_cn:.1f})."
        notes.append(f"Seluruh bahan yang Anda pilih memiliki C/N lebih tinggi dari target. Hasil optimasi dibatasi pada C/N terendah yang memungkinkan ({min_possible_cn:.1f}:1).")
        target_cn = min_possible_cn
    elif target_cn > max_possible_cn:
        feasibility = f"Terbatas: Target C/N ({target_cn:.1f}) di atas batas tertinggi bahan terpilih ({max_possible_cn:.1f})."
        notes.append(f"Tidak ada bahan berkadar karbon cukup tinggi dalam pilihan Anda untuk mencapai C/N {target_cn:.1f}:1. Tambahkan bahan tinggi karbon seperti sekam atau serbuk gergaji.")
        target_cn = max_possible_cn

    try:
        u_min = min(0.03, 1.0 / n_mats)
        u_max = max(0.90, 1.0 / n_mats)
        weights, converged = _solve_spg(
            c_per_kg_wet=c_per_kg_wet,
            n_per_kg_wet=n_per_kg_wet,
            p_per_kg_wet=p_per_kg_wet,
            k_per_kg_wet=k_per_kg_wet,
            target_weight=target_weight,
            target_cn=target_cn,
            priority=req.priority,
            u_min=u_min,
            u_max=u_max,
        )
        if not converged:
            feasibility = "Heuristik: Solver konvergen mendekati nilai target."
            notes.append("Konvergensi eksak tidak tercapai sepenuhnya, formula dialokasikan dengan aproksimasi terdekat.")
    except Exception as e:
        weights = [target_weight / n_mats] * n_mats
        feasibility = "Aproksimasi Standar"
        notes.append(f"Catatan solver: {str(e)}")

    # Calculate actual achieved metrics with dry-basis mass balance
    total_dry = 0.0
    final_c_kg = 0.0
    final_n_kg = 0.0
    final_p_elem_kg = 0.0
    final_k_elem_kg = 0.0

    for i in range(n_mats):
        dw = weights[i] * dm_fractions[i]
        total_dry += dw
        final_c_kg += dw * (c_dw_vals[i] / 100.0)
        final_n_kg += dw * (n_dw_vals[i] / 100.0)
        final_p_elem_kg += dw * (p_dw_vals[i] / 100.0)
        final_k_elem_kg += dw * (k_dw_vals[i] / 100.0)

    final_p2o5_kg = final_p_elem_kg * P_TO_P2O5
    final_k2o_kg = final_k_elem_kg * K_TO_K2O

    achieved_cn = final_c_kg / (final_n_kg + 1e-6)
    achieved_n_dw_pct = (final_n_kg / total_dry) * 100.0 if total_dry > 0 else 0.0
    achieved_p2o5_dw_pct = (final_p2o5_kg / total_dry) * 100.0 if total_dry > 0 else 0.0
    achieved_k2o_dw_pct = (final_k2o_kg / total_dry) * 100.0 if total_dry > 0 else 0.0

    materials_list: List[OptimizedMaterial] = []
    for i, name in enumerate(valid_materials):
        w_kg = float(weights[i])
        pct = (w_kg / target_weight) * 100.0
        role = ORGANIC_DATABASE[name]["character"]
        materials_list.append(OptimizedMaterial(
            name=name,
            recommended_wet_kg=round(w_kg, 1),
            percentage=round(pct, 1),
            role=role
        ))

    npk_label = f"N-P2O5-K2O (Basis Kering): {achieved_n_dw_pct:.2f}% - {achieved_p2o5_dw_pct:.2f}% - {achieved_k2o_dw_pct:.2f}%"

    notes.append(
        "Perhitungan optimasi mengonversi berat basah ke fraksi berat kering untuk menjamin akurasi rasio C/N campuran aktual."
    )

    return SolidOptimizationResponse(
        target_total_weight_kg=target_weight,
        target_c_n_ratio=req.target_c_n_ratio,
        estimated_achieved_c_n=round(achieved_cn, 1),
        estimated_npk=npk_label,
        feasibility_status=feasibility,
        materials=materials_list,
        notes=notes
    )
