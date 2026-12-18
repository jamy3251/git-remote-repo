#include "Game/LLRingWorld.h"
#include "Components/PointLightComponent.h"
#include "Engine/PointLight.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "Game/LLWorld.h"
#include "Rules/LLRing.h"

namespace LLRingMap
{
const FVector Cross(2600, 0, 0);
float Sway = 0;

namespace
{
	const float Ends[FLLRing::Roads] = {91500, 93000, 85300, 96000};   // 길이 끝나는 곳(구역 마을 안)
	const float Phase[FLLRing::Roads] = {0.f, 1.3f, 2.6f, 4.0f};

	const TArray<FVector>& Path(int32 R)
	{
		static TArray<FVector> P[FLLRing::Roads];
		if (!P[0].Num())
		{
			P[0] = {Cross, Cross + FVector(0, -120000, 0)};
			P[1] = {Cross, Cross + FVector(120000, 0, 0)};
			P[2] = {Cross, Cross + FVector(0, 120000, 0)};
			// 서쪽 길은 주점 옆을 돌아 나간다
			P[3] = {Cross, FVector(1300, -1800, 0), FVector(-2600, -1800, 0), FVector(-120000, -1800, 0)};
		}
		return P[FMath::Clamp(R, 0, 3)];
	}

	FVector Base(int32 R, float D)
	{
		const TArray<FVector>& P = Path(R);
		if (D <= 0) return P[0] + (P[1] - P[0]).GetSafeNormal() * D;
		for (int32 i = 0; i + 1 < P.Num(); ++i)
		{
			const float L = FVector::Dist(P[i], P[i + 1]);
			if (D <= L || i + 2 == P.Num()) return P[i] + (P[i + 1] - P[i]).GetSafeNormal() * D;
			D -= L;
		}
		return P.Last();
	}

	FVector Perp(const FVector& T) { return FVector(-T.Y, T.X, 0); }
	float Rand(FRandomStream& S, float A, float B) { return S.FRandRange(A, B); }
}

FVector Road(int32 R, float D)
{
	const FVector T = (Base(R, D + 60) - Base(R, D - 60)).GetSafeNormal2D();
	const float Ramp = FMath::Clamp((D - 1500) / 4000, 0.f, 1.f);
	return Base(R, D) + Perp(T) * 620 * FMath::Sin(D / 3300 + Phase[R]) * Ramp;
}

FVector Tangent(int32 R, float D) { return (Road(R, D + 50) - Road(R, D - 50)).GetSafeNormal2D(); }
FVector Side(int32 R, float D, float Off) { return Road(R, D) + Perp(Tangent(R, D)) * Off; }
float Yaw(int32 R, float D) { return Tangent(R, D).Rotation().Yaw; }

static FVector Slide(int32 R, int32 I)
{
	if (R != FLLRing::N || I < FLLRing::Gate(FLLRing::N)) return FVector::ZeroVector;
	return Perp(Tangent(R, FLLRing::Spot(I))) * Sway * FMath::Sin(I * 1.9f + 0.6f);
}
FVector LampSpot(int32 R, int32 I) { return Side(R, FLLRing::Spot(I), 235) + Slide(R, I); }
FVector StandSpot(int32 R, int32 I) { return Side(R, FLLRing::Spot(I), 110) + Slide(R, I); }

int32 Nearest(const FVector& P, float* OutD, float* OutOff)
{
	int32 Best = -1;
	float BestDist = 1e12f, BestD = 0;
	for (int32 r = 0; r < FLLRing::Roads; ++r)
	{
		// 거칠게 찾고 그 둘레를 다시 본다
		float D0 = 0, Dist0 = 1e12f;
		for (float D = 0; D <= Ends[r] + 4000; D += 1000) { const float X = FVector::DistSquared2D(Road(r, D), P); if (X < Dist0) { Dist0 = X; D0 = D; } }
		for (float D = FMath::Max(0.f, D0 - 1000); D <= D0 + 1000; D += 50) { const float X = FVector::DistSquared2D(Road(r, D), P); if (X < Dist0) { Dist0 = X; D0 = FMath::Max(0.f, D); } }
		if (Dist0 < BestDist) { BestDist = Dist0; Best = r; BestD = D0; }
	}
	if (OutD) *OutD = BestD;
	if (OutOff && Best >= 0) *OutOff = FVector::DotProduct(P - Road(Best, BestD), Perp(Tangent(Best, BestD)));
	return Best;
}

bool InTavern(const FVector& P) { return P.X < 15 && P.X > -1250 && FMath::Abs(P.Y) < 530; }
bool InForest(const FVector& P) { return P.X < -52300 && P.Y > -13000 && P.Y < 9000; }

FVector Gate(int32 R)
{
	static const float At[FLLRing::Roads] = {85500, 84500, 83300, 84000};
	return Road(R, At[FMath::Clamp(R, 0, 3)]);
}

FVector Pen() { return Side(FLLRing::E, 86500, -2300); }
float PenHalf() { return 650; }
FVector PenDoor() { return Pen() - FVector(0, PenHalf() + 120, 0); }   // 문은 길 반대쪽: 사슴 뒤로 돌아가야 몬다
bool InPen(const FVector& P) { const FVector C = Pen(); return FMath::Abs(P.X - C.X) < PenHalf() - 60 && FMath::Abs(P.Y - C.Y) < PenHalf() - 60; }
FVector Dock() { return Road(FLLRing::S, 85150); }
FVector FarDock() { return Road(FLLRing::S, 90300); }
FVector Clearing() { return Side(FLLRing::W, 86500, 3000); }
TArray<FVector> ForestPath()
{
	return {Road(FLLRing::W, 56500), Side(FLLRing::W, 60000, 1300), Side(FLLRing::W, 64000, 2200), Side(FLLRing::W, 68500, 1100), Side(FLLRing::W, 73000, 2500),
		Side(FLLRing::W, 77500, 3400), Side(FLLRing::W, 82000, 2600), Clearing()};
}
FVector BellAt() { return Side(FLLRing::N, 92200, 1300) + FVector(0, 0, 1650); }
FVector Stall(int32 R) { return Side(R, 2700, R == FLLRing::W ? -700 : 700); }

FVector Seat(int32 I)
{
	static const FVector S[] = {{-1000, 395, 0}, {-840, 395, 0}, {-400, 395, 0}, {-200, 395, 0}, {-700, -395, 0}, {-420, -395, 0}, {-280, -395, 0},
		{-330, 170, 0}, {-330, -170, 0}, {-700, 170, 0}, {-700, -170, 0}, {-1100, 380, 0}, {-1100, -300, 0}, {-150, 170, 0}, {-150, -170, 0}};
	return S[FMath::Clamp(I, 0, int32(UE_ARRAY_COUNT(S)) - 1)];
}
FVector Rest(int32 I)
{
	static const FVector S[] = {{-1010, 190, 0}, {-1010, -170, 0}, {-900, 80, 0}, {-900, -60, 0}, {-1110, 60, 0}};
	return S[FMath::Clamp(I, 0, int32(UE_ARRAY_COUNT(S)) - 1)];
}

FVector Home(const FString& W)
{
	using R = FLLRing;
	if (W == TEXT("eungyeol")) return Gate(R::N) + FVector(-180, -150, 0);
	if (W == TEXT("garam")) return Side(R::N, 89800, 900);
	if (W == TEXT("seorim")) return Side(R::N, 88000, -1300);
	if (W == TEXT("tuga")) return Pen() + FVector(PenHalf() + 260, 300, 0);
	if (W == TEXT("kum")) return Side(R::E, 80500, -2600);
	if (W == TEXT("oreu")) return Side(R::E, 90500, 1300);
	if (W == TEXT("dengi")) return Side(R::E, 89000, -500);
	if (W == TEXT("mulsae")) return Dock() + FVector(-160, -260, 0);
	if (W == TEXT("duru")) return FarDock() + FVector(400, 600, 0);
	if (W == TEXT("danbi")) return FarDock() + FVector(-500, 800, 0);
	if (W == TEXT("sori")) return Road(R::W, 53600) + FVector(0, -260, 0);   // 숲 바로 바깥
	if (W == TEXT("neoul")) return Clearing() + FVector(-250, -200, 0);
	if (W == TEXT("darae")) return Clearing() + FVector(260, -320, 0);
	return Cross;
}

// ---------- 짓기 ----------

namespace
{
	struct FKeepOut { FVector At; float R; };

	bool NearAnyRoad(const FVector& P, float Width)
	{
		float D = 0, Off = 0;
		return Nearest(P, &D, &Off) >= 0 && FMath::Abs(Off) < Width;
	}

	void Lamp(UWorld* W, const FVector& At, const FLinearColor& C, float Candela, float Radius)
	{
		APointLight* L = W->SpawnActor<APointLight>(At, FRotator::ZeroRotator);
		UPointLightComponent* P = L->PointLightComponent;
		P->SetMobility(EComponentMobility::Movable);
		P->SetIntensityUnits(ELightUnits::Candelas);
		P->SetIntensity(Candela); P->SetLightColor(C); P->SetAttenuationRadius(Radius); P->SetCastShadows(false);
	}

	void House(UWorld* W, const FVector& At, float Yaw, const FVector& Size, UMaterialInterface* Wall, UMaterialInterface* Roof, const FLinearColor& Window)
	{
		using namespace LLWorld;
		const FRotator Rot(0, Yaw, 0);
		Shape(W, TEXT("Cube"), At + FVector(0, 0, Size.Z / 2), Size, Wall, Rot);
		for (float S : {-1.f, 1.f})
			Shape(W, TEXT("Cube"), At + Rot.RotateVector(FVector(0, S * Size.Y * .27f, Size.Z + Size.Y * .2f)), {Size.X + 60, Size.Y * .62f, 16}, Roof, Rot + FRotator(0, 0, S * 30), false);
		// 창 둘: 건너편에서도 집인 줄 안다
		for (float S : {-1.f, 1.f})
			Shape(W, TEXT("Cube"), At + Rot.RotateVector(FVector(S * Size.X * .25f, Size.Y / 2 + 2, Size.Z * .55f)), {70, 4, 60}, Glow(Window), Rot, false);
	}
}

void Build(UWorld* W, FBuilt& Out)
{
	using namespace LLWorld;
	using R = FLLRing;
	FRandomStream Rs(4242);
	UMaterialInterface* Gravel = Flat({.105f, .102f, .094f}, .9f), *Dark = Flat({.045f, .032f, .024f}), *Wood = Flat({.11f, .065f, .038f});
	UMaterialInterface* Reed = Flat({.135f, .115f, .062f}, .9f), *DryGrass = Flat({.12f, .11f, .095f}, .95f), *Stone = Flat({.16f, .16f, .155f}, .85f);
	UMaterialInterface* Pine = Flat({.018f, .035f, .026f}, .9f), *Bark = Flat({.035f, .026f, .02f}), *Crop = Flat({.07f, .11f, .04f}, .9f);
	const TCHAR* Cube = TEXT("Cube"), *Cyl = TEXT("Cylinder"), *Cone = TEXT("Cone"), *Ball = TEXT("Sphere");

	// 길과 갈림목 마당
	TArray<FTransform> Slabs;
	for (int32 r = 0; r < R::Roads; ++r)
		for (float D = 300; D < Ends[r]; D += 120)
		{
			const FVector A = Road(r, D), B = Road(r, D + 120);
			Slabs.Add(FTransform(FRotator(0, (B - A).Rotation().Yaw + Rs.FRandRange(-5, 5), 0), A + FVector(0, 0, Rs.FRandRange(-3.5f, -1.5f)), FVector(1.35f, Rs.FRandRange(2.8f, 3.3f), .08f)));
		}
	for (int32 i = 0; i < 70; ++i)
	{
		const float A = Rs.FRandRange(0, 2 * PI), D = 1400 * FMath::Sqrt(Rs.FRand());
		Slabs.Add(FTransform(FRotator(0, Rs.FRandRange(0, 360), 0), Cross + FVector(FMath::Cos(A) * D, FMath::Sin(A) * D, -2), FVector(1.6f, 1.6f, .08f)));
	}
	Instanced(W, Cube, Gravel, Slabs, false, 60000);
	// 갈림목 표지: 기울어진 장승 하나, 팔이 넷
	Shape(W, Cyl, Cross + FVector(-500, 650, 150), {22, 22, 300}, Wood);
	for (int32 r = 0; r < R::Roads; ++r)
	{
		const FVector T = Tangent(r, 900);
		Shape(W, Cube, Cross + FVector(-500, 650, 250 - r * 22) + T * 55, {110, 14, 18}, Wood, FRotator(0, T.Rotation().Yaw, 0), false);
	}

	// 길가 풀과 나무. 구역마다 결이 다르다
	TArray<FTransform> Reeds, Dry, Rocks, Trunks, Branches, PineTrunk, PineTop;
	const TArray<FVector> Path = ForestPath();
	auto OnPath = [&](const FVector& P, float Width)
	{
		for (int32 i = 0; i + 1 < Path.Num(); ++i) if (FMath::PointDistToSegment(P * FVector(1, 1, 0), Path[i] * FVector(1, 1, 0), Path[i + 1] * FVector(1, 1, 0)) < Width) return true;
		return FVector::Dist2D(P, Clearing()) < 1100;
	};
	auto Special = [&](const FVector& P)
	{
		return FVector::Dist2D(P, Pen()) < 1300 || FVector::Dist2D(P, Side(R::N, 91000, 0)) < 3600 || (P.Y > Road(R::S, 84000).Y - 800 && FMath::Abs(P.X - Cross.X) < 9000)
			|| FVector::Dist2D(P, Cross) < 1900 || (P.X < 300 && P.X > -1800 && FMath::Abs(P.Y) < 2500) || OnPath(P, 380);
	};
	auto NearLamp = [&](int32 r, const FVector& P) { const float D = FVector::Dist2D(P, Road(r, 0)); (void)D; for (int32 i = 0; i < R::Slots; ++i) if (FVector::Dist2D(P, Side(r, R::Spot(i), 235)) < 420) return true; return false; };

	for (int32 r = 0; r < R::Roads; ++r)
	{
		const bool bForestRoad = r == R::W;
		for (int32 C = 0; C < 1300; ++C)
		{
			const float D = Rs.FRandRange(1800, Ends[r] + 2000), S = Rs.FRand() < .5f ? -1 : 1, Off = S * (330 + FMath::Square(Rs.FRand()) * 4200);
			const FVector Mid = Side(r, D, Off);
			const bool bDry = r == R::N;
			const int32 N = bDry ? 10 : 20;
			for (int32 i = 0; i < N; ++i)
			{
				FVector P = Mid + FVector(Rs.FRandRange(-140, 140), Rs.FRandRange(-140, 140), 0);
				const float H = Rs.FRandRange(bDry ? 40 : 90, bDry ? 110 : 230);
				const FRotator Tilt(Rs.FRandRange(-13, 13), Rs.FRandRange(0, 360), Rs.FRandRange(-13, 13));
				if (bForestRoad && D > 56000) continue;   // 숲 바닥은 맨땅이다
				if (Special(P) || NearLamp(r, P) || (D < 9000 && NearAnyRoad(P, 260)) || FMath::Abs(FVector::DotProduct(P - Road(r, D), FVector(-Tangent(r, D).Y, Tangent(r, D).X, 0))) < 240) continue;
				P.Z = H * .48f;
				(bDry ? Dry : Reeds).Add(FTransform(Tilt, P, FVector(.022f, .012f, H / 100)));
			}
			if (bDry && Rs.FRand() < .25f && !Special(Mid) && !NearLamp(r, Mid)) Rocks.Add(FTransform(FRotator(Rs.FRandRange(-20, 20), Rs.FRandRange(0, 360), 0), Mid + FVector(0, 0, 10), FVector(Rs.FRandRange(.5f, 1.4f), Rs.FRandRange(.5f, 1.2f), Rs.FRandRange(.3f, .7f))));
		}
		// 죽은 나무
		for (int32 i = 0; i < 110; ++i)
		{
			const float D = Rs.FRandRange(2500, Ends[r] + 3000), Off = (Rs.FRand() < .5f ? -1 : 1) * Rs.FRandRange(560, 5200), H = Rs.FRandRange(380, 900);
			const FVector P = Side(r, D, Off);
			const FRotator Lean(Rs.FRandRange(-7, 7), Rs.FRandRange(0, 360), Rs.FRandRange(-7, 7));
			const bool bSkip = Special(P) || (bForestRoad && D > 56000) || (D < 12000 && NearAnyRoad(P, 520)) || NearLamp(r, P);
			if (!bSkip) Trunks.Add(FTransform(Lean, P + FVector(0, 0, H / 2 - 10), FVector(.22f, .22f, H / 100)));
			for (int32 B = 0; B < 6; ++B)
			{
				const float L = Rs.FRandRange(90, 260); const FRotator Q(Rs.FRandRange(25, 65), Rs.FRandRange(0, 360), 0);
				if (!bSkip) Branches.Add(FTransform(FRotationMatrix::MakeFromZ(Q.Vector()).Rotator(), P + FVector(0, 0, H * Rs.FRandRange(.45f, .95f)) + Q.Vector() * L * .5f, FVector(.07f, .07f, L / 100)));
			}
		}
	}
	// 길 사이 빈 땅에도 갈대와 나무가 드문드문 있다
	for (int32 i = 0; i < 900; ++i)
	{
		const FVector P(Rs.FRandRange(-95000, 95000), Rs.FRandRange(-95000, 95000), 0);
		if (Special(P) || InForest(P) || NearAnyRoad(P, 1800)) continue;
		if (i % 3 == 0) { const float H = Rs.FRandRange(380, 800); Trunks.Add(FTransform(FRotator(Rs.FRandRange(-7, 7), 0, Rs.FRandRange(-7, 7)), P + FVector(0, 0, H / 2), FVector(.22f, .22f, H / 100))); }
		else for (int32 k = 0; k < 18; ++k) { const float H = Rs.FRandRange(90, 220); Reeds.Add(FTransform(FRotator(Rs.FRandRange(-13, 13), Rs.FRandRange(0, 360), 0), P + FVector(Rs.FRandRange(-160, 160), Rs.FRandRange(-160, 160), H * .48f), FVector(.022f, .012f, H / 100))); }
	}

	// 바늘솔 숲: 촘촘한 검은 솔. 길과 솔이의 길은 비워 둔다
	for (int32 i = 0; i < 1500; ++i)
	{
		const float D = Rs.FRandRange(56300, 104000), Off = Rs.FRandRange(-10000, 10000);
		const FVector P = Side(R::W, D, Off);
		if (FMath::Abs(Off) < 520 || OnPath(P, 420) || NearLamp(R::W, P)) continue;
		const float H = Rs.FRandRange(1300, 2600);
		PineTrunk.Add(FTransform(FRotator(Rs.FRandRange(-3, 3), 0, Rs.FRandRange(-3, 3)), P + FVector(0, 0, H / 2), FVector(.32f, .32f, H / 100)));
		for (int32 k = 0; k < 3; ++k)
		{
			const float Z = H * (.35f + k * .22f), Wd = (3.2f - k * .8f) * Rs.FRandRange(.85f, 1.15f);
			PineTop.Add(FTransform(FRotator(0, Rs.FRandRange(0, 360), 0), P + FVector(0, 0, Z + 250), FVector(Wd, Wd, 5.2f - k)));
		}
	}

	// 버들밭: 밭두렁과 작물 줄
	TArray<FTransform> Rows;
	for (float D = 61000; D < 84500; D += 420)
		for (float S : {-1.f, 1.f})
			for (float Off = 750; Off < 4300; Off += 380)
			{
				if (Rs.FRand() < .25f) continue;
				const FVector P = Side(R::E, D, S * Off);
				if (Special(P) || NearLamp(R::E, P)) continue;
				Rows.Add(FTransform(FRotator(0, Yaw(R::E, D), 0), P + FVector(0, 0, 14), FVector(3.6f, .55f, .28f)));
			}

	Instanced(W, Cube, Reed, Reeds, false, 5000);
	Instanced(W, Cube, DryGrass, Dry, false, 5000);
	Instanced(W, Ball, Stone, Rocks, true, 15000);
	Instanced(W, Cyl, Dark, Trunks, true, 16000);
	Instanced(W, Cyl, Dark, Branches, false, 9000);
	Instanced(W, Cyl, Bark, PineTrunk, true, 14000);
	Instanced(W, Cone, Pine, PineTop, false, 14000);
	Instanced(W, Cube, Crop, Rows, false, 9000);

	// ---------- 북쪽 종마루 폐교 ----------
	{
		const FVector C = Side(R::N, 92500, 0);
		const float Y = Yaw(R::N, 90000) + 180;      // 정면이 길 쪽
		const FRotator Rot(0, Y + 90, 0);
		UMaterialInterface* Plaster = Flat({.13f, .13f, .14f}), *Slate = Flat({.03f, .034f, .04f}, .6f);
		Shape(W, Cube, C + FVector(0, 0, 400), {3400, 1200, 800}, Plaster, Rot);
		Shape(W, Cube, C + FVector(0, 0, 830), {3500, 1300, 60}, Slate, Rot);
		// 높은 창의 은빛
		for (int32 i = -3; i <= 3; ++i)
			for (float Z : {260.f, 600.f})
				Shape(W, Cube, C + Rot.RotateVector(FVector(i * 440.f, 608, Z)), {150, 6, 170}, Glow({.55f, .65f, .9f}), Rot, false);
		// 바깥 계단: 이층 문으로 오른다. 목소리가 나는 곳
		for (int32 s = 0; s < 9; ++s) Shape(W, Cube, C + Rot.RotateVector(FVector(-200, 650 + (8 - s) * 45, 25 + s * 45)), {360, 60, 50}, Stone, Rot);
		Shape(W, Cube, C + Rot.RotateVector(FVector(-200, 640, 440)), {420, 80, 20}, Stone, Rot);
		// 종루
		const FVector Tw = BellAt() - FVector(0, 0, 1650);
		Shape(W, Cube, Tw + FVector(0, 0, 700), {420, 420, 1400}, Plaster);
		for (float Sx : {-1.f, 1.f}) for (float Sy : {-1.f, 1.f}) Shape(W, Cube, Tw + FVector(Sx * 180, Sy * 180, 1600), {40, 40, 400}, Dark);
		Shape(W, Cone, Tw + FVector(0, 0, 1950), {560, 560, 300}, Slate);
		AStaticMeshActor* Bell = Shape(W, Cone, BellAt(), {150, 150, 140}, Flat({.30f, .22f, .08f}, .35f), FRotator::ZeroRotator, false);
		Out.Bell = Bell;
		Lamp(W, Tw + FVector(0, 0, 1500), {.6f, .7f, 1}, 30, 4500);
		// 문: 기둥 둘과 가로대
		const FVector G = Gate(R::N);
		for (float S : {-1.f, 1.f}) Shape(W, Cyl, Side(R::N, 85500, S * 330) + FVector(0, 0, 160), {24, 24, 320}, Dark);
		Shape(W, Cube, G + FVector(0, 0, 320), {40, 760, 30}, Dark, FRotator(0, Yaw(R::N, 85500) + 90, 0), false);
		// 운동장 담
		for (float D = 86200; D < 95500; D += 700) for (float S : {-1.f, 1.f}) Shape(W, Cube, Side(R::N, D, S * 3000) + FVector(0, 0, 70), {560, 30, 140}, Stone, FRotator(0, Yaw(R::N, D), 0));
	}

	// ---------- 동쪽 버들밭 ----------
	{
		UMaterialInterface* Mud = Flat({.09f, .07f, .045f}), *Thatch = Flat({.20f, .16f, .07f});
		const FVector P = Pen();
		const float H = PenHalf();
		// 우리: 말뚝을 둘러 박고 길 반대쪽(-Y)에 문
		for (float X = -H; X <= H; X += 130)
			for (float Sy : {-1.f, 1.f})
			{
				if (Sy < 0 && FMath::Abs(X) < 390) continue;
				Shape(W, Cyl, P + FVector(X, Sy * H, 75), {14, 14, 150}, Wood);
			}
		for (float Y = -H; Y <= H; Y += 130) for (float Sx : {-1.f, 1.f}) Shape(W, Cyl, P + FVector(Sx * H, Y, 75), {14, 14, 150}, Wood);
		for (float Z : {55.f, 120.f})
		{
			Shape(W, Cube, P + FVector(0, H, Z), {2 * H, 8, 8}, Wood, FRotator::ZeroRotator, false);
			for (float Sx : {-1.f, 1.f}) Shape(W, Cube, P + FVector(Sx * (H + 390) / 2, -H, Z), {H - 390, 8, 8}, Wood, FRotator::ZeroRotator, false);   // 문 자리는 비운다
		}
		// 문 양쪽 기둥과 풀 더미: 멀리서도 문이 보이게
		for (float Sx : {-1.f, 1.f}) Shape(W, Cyl, P + FVector(Sx * 390, -H, 110), {22, 22, 220}, Wood);
		Shape(W, Ball, P + FVector(0, -H + 260, 20), {260, 200, 60}, Flat({.16f, .15f, .06f}), FRotator::ZeroRotator, false);
		// 오크 집 셋, 샘, 버드나무
		House(W, Side(R::E, 89500, -1700), Yaw(R::E, 89000), {900, 700, 330}, Mud, Thatch, {3, 1.6f, .5f});
		House(W, Side(R::E, 91500, 1700), Yaw(R::E, 91000) + 180, {1000, 650, 320}, Mud, Thatch, {3, 1.6f, .5f});
		House(W, Side(R::E, 94000, -600), Yaw(R::E, 94000) + 90, {800, 650, 300}, Mud, Thatch, {3, 1.6f, .5f});
		const FVector Spring = Side(R::E, 89000, 450);
		Shape(W, Cyl, Spring + FVector(0, 0, 4), {420, 420, 8}, Glow({.05f, .35f, .30f}), FRotator::ZeroRotator, false);
		for (int32 i = 0; i < 10; ++i) { const float A = i * PI / 5; Shape(W, Ball, Spring + FVector(FMath::Cos(A) * 230, FMath::Sin(A) * 230, 15), {70, 60, 40}, Stone); }
		Lamp(W, Spring + FVector(0, 0, 80), {.2f, .9f, .7f}, 4, 900);
		for (int32 i = 0; i < 9; ++i)
		{
			const FVector T = Side(R::E, Rs.FRandRange(86000, 95000), (i % 2 ? 1 : -1) * Rs.FRandRange(2300, 4200));
			Shape(W, Cyl, T + FVector(0, 0, 300), {45, 45, 600}, Bark);
			for (int32 k = 0; k < 6; ++k) { const float A = k * PI / 3; Shape(W, Cone, T + FVector(FMath::Cos(A) * 160, FMath::Sin(A) * 160, 330), {110, 110, 520}, Flat({.05f, .075f, .035f}), FRotator(180, 0, 0), false); }
		}
	}

	// ---------- 남쪽 여울 나루 ----------
	{
		UMaterialInterface* Water = Flat({.006f, .012f, .018f}, .05f), *Plank = Flat({.10f, .07f, .045f});
		const float Near = Road(R::S, 85600).Y, Far = Road(R::S, 89700).Y;
		Shape(W, Cube, FVector(Cross.X, (Near + Far) / 2, -8), {150000, Far - Near, 10}, Water, FRotator::ZeroRotator, false);
		// 강가: 사람은 물에 들어가지 않는다
		AStaticMeshActor* Bank = Shape(W, Cube, FVector(Cross.X, Near + 40, 150), {150000, 40, 300}, Water);
		Bank->SetActorHiddenInGame(true);
		// 나루: 길 끝에서 물 위로 판자
		for (float D = 83000; D < 85600; D += 70) Shape(W, Cube, Road(R::S, D) + FVector(0, 0, 18), {300, 64, 8}, Plank, FRotator(0, Yaw(R::S, D) + 90 + Rs.FRandRange(-2, 2), 0), false);
		Shape(W, Cube, Road(R::S, 85520), {320, 120, 40}, Plank, FRotator(0, Yaw(R::S, 85520) + 90, 0));
		// 말뚝과 흉내새
		for (int32 i = 0; i < 3; ++i)
		{
			const FVector P = Side(R::S, 84300 + i * 520, i % 2 ? 230 : -230);
			Shape(W, Cyl, P + FVector(0, 0, 110), {20, 20, 220}, Wood);
			AStaticMeshActor* B = Shape(W, Ball, P + FVector(0, 0, 240), {26, 18, 22}, Flat({.015f, .015f, .02f}), FRotator(0, Rs.FRandRange(0, 360), 0), false);
			Shape(W, Cone, P + FVector(14, 0, 244), {8, 8, 14}, Flat({.25f, .2f, .05f}), FRotator(-90, 0, 0), false);
			Out.Birds.Add(B);
		}
		// 건너편 자유시: 물 위 기둥집과 따뜻한 창
		UMaterialInterface* Stilt = Flat({.07f, .05f, .035f}), *Roof = Flat({.05f, .04f, .03f});
		for (int32 i = 0; i < 9; ++i)
		{
			const FVector At = FVector(Cross.X + (i - 4) * 1500 + Rs.FRandRange(-300, 300), Far + 900 + (i % 3) * 1300, 0);
			for (float Sx : {-1.f, 1.f}) for (float Sy : {-1.f, 1.f}) Shape(W, Cyl, At + FVector(Sx * 280, Sy * 220, 110), {20, 20, 220}, Stilt);
			House(W, At + FVector(0, 0, 200), 180 + Rs.FRandRange(-10, 10), {700, 520, 300}, Stilt, Roof, {4, 2, .7f});
		}
		for (float D = 89700; D < 91200; D += 70) Shape(W, Cube, Road(R::S, D) + FVector(0, 0, 18), {300, 64, 8}, Plank, FRotator(0, Yaw(R::S, D) + 90, 0), false);
		Lamp(W, FarDock() + FVector(0, 0, 300), {1, .6f, .3f}, 18, 3500);
		Shape(W, Ball, FarDock() + FVector(0, 0, 300), {20, 20, 26}, Glow({14, 7, 2.5f}), FRotator::ZeroRotator, false);
	}

	// ---------- 서쪽 바늘솔 숲의 공터 ----------
	{
		const FVector C = Clearing();
		for (int32 i = 0; i < 5; ++i) { const float A = i * 2 * PI / 5 + .4f; Shape(W, Cyl, C + FVector(FMath::Cos(A) * 520, FMath::Sin(A) * 520, 25), {60, 60, 200}, Bark, FRotator(90, FMath::RadiansToDegrees(A) + 90, 0)); }
		for (int32 i = 0; i < 3; ++i) { const float A = i * 2.1f + 1; Shape(W, Cone, C + FVector(FMath::Cos(A) * 1050, FMath::Sin(A) * 1050, 230), {520, 520, 460}, Flat({.04f, .045f, .03f})); }
		// 갓 쓴 등: 빛이 아래로만 떨어진다
		Shape(W, Cyl, C + FVector(0, 0, 90), {12, 12, 180}, Wood);
		Shape(W, Cone, C + FVector(0, 0, 200), {80, 80, 50}, Bark);
		Shape(W, Ball, C + FVector(0, 0, 168), {14, 14, 18}, Glow({1.2f, 1.8f, 3.2f}), FRotator::ZeroRotator, false);
		Lamp(W, C + FVector(0, 0, 150), {.45f, .6f, 1}, 6, 1300);
	}

	// ---------- 장날 천막: 장날 아침까지는 숨겨 둔다 ----------
	const FLinearColor Tint[R::Roads] = {{.55f, .65f, .95f}, {.35f, .55f, .2f}, {1, .55f, .25f}, {.25f, .45f, .9f}};
	for (int32 r = 0; r < R::Roads; ++r)
	{
		AActor* Root = W->SpawnActor<AActor>();
		USceneComponent* RC = NewObject<USceneComponent>(Root); Root->SetRootComponent(RC); RC->RegisterComponent();
		const FVector At = Stall(r);
		const float Y = Yaw(r, 2700) + 90;
		TArray<AActor*> Parts = {
			Shape(W, Cube, At + FVector(0, 0, 45), {260, 110, 90}, Wood, FRotator(0, Y, 0)),
			Shape(W, Cone, At + FVector(0, 0, 330), {420, 420, 170}, Flat(Tint[r] * .18f), FRotator(0, Y, 0), false),
			Shape(W, Ball, At + FVector(0, 0, 230), {16, 16, 20}, Glow(Tint[r] * 6), FRotator::ZeroRotator, false)};
		for (float Sx : {-1.f, 1.f}) for (float Sy : {-1.f, 1.f}) Parts.Add(Shape(W, Cyl, At + FRotator(0, Y, 0).RotateVector(FVector(Sx * 170, Sy * 170, 120)), {10, 10, 240}, Wood, FRotator::ZeroRotator, false));
		APointLight* L = W->SpawnActor<APointLight>(At + FVector(0, 0, 220), FRotator::ZeroRotator);
		L->PointLightComponent->SetMobility(EComponentMobility::Movable);
		L->PointLightComponent->SetIntensityUnits(ELightUnits::Candelas); L->PointLightComponent->SetIntensity(14); L->PointLightComponent->SetLightColor(Tint[r]);
		L->PointLightComponent->SetAttenuationRadius(1500); L->PointLightComponent->SetCastShadows(false);
		Parts.Add(L);
		for (AActor* A : Parts) { A->AttachToActor(Root, FAttachmentTransformRules::KeepWorldTransform); A->SetActorHiddenInGame(true); A->SetActorEnableCollision(false); }
		Root->SetActorHiddenInGame(true);
		Root->SetActorEnableCollision(false);
		Out.Stalls.Add(Root);
	}
}
}
