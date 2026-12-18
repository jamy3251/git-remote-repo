#include "Game/LLWorld.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/ExponentialHeightFogComponent.h"
#include "Components/HierarchicalInstancedStaticMeshComponent.h"
#include "Components/PointLightComponent.h"
#include "Engine/DirectionalLight.h"
#include "Engine/ExponentialHeightFog.h"
#include "Engine/PointLight.h"
#include "Engine/PostProcessVolume.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Sound/SoundAttenuation.h"
#include "Sound/SoundWave.h"

namespace LLWorld
{
FBend Bend;
TArray<TPair<FVector, FVector>> Clear;
static bool Cleared(const FVector& P, float R)
{
	for (const auto& C : Clear) if (FMath::PointDistToSegment(FVector(P.X, P.Y, 0), FVector(C.Key.X, C.Key.Y, 0), FVector(C.Value.X, C.Value.Y, 0)) < R) return true;
	return false;
}
static float HillAt = 1e9f;
constexpr float HillRun = 11500, HillTop = 2000;
float Height(float X) { return HillTop * FMath::Clamp((X - HillAt) / HillRun, 0.f, 1.f); }
FVector Road(float D)
{
	float Y = 700.f * FMath::Sin(D / 3200.f);
	if (D > Bend.From) Y += Bend.Amp * (1 - FMath::Cos((D - Bend.From) / 4200.f));
	return FVector(D, Y, Height(D));
}
FVector RoadSide(float D, float Off)
{
	const FVector T = (Road(D + 50) - Road(D - 50)).GetSafeNormal();
	return Road(D) + FVector(-T.Y, T.X, 0) * Off;
}
FVector TraySpot() { return {-930, -330, 100}; }
FVector HookSpot() { return {-45, 190, 150}; }
FVector StartSpot() { return {-65, 20, 100}; }

FVector SeatOf(const FString& W)
{
	if (W == TEXT("boran")) return {-120, -190, 0};
	if (W == TEXT("baru")) return {-560, 390, 0};
	if (W == TEXT("nuri")) return {-250, 390, 0};
	if (W == TEXT("haeon")) return {-480, -390, 0};
	if (W == TEXT("deoksan")) return {-620, -390, 0};
	if (W == TEXT("yeoul")) return {-1000, 190, 0};
	if (W == TEXT("yeondu")) return {-800, 390, 0};
	if (W == TEXT("yeonho")) return {-1000, -170, 0};
	if (W == TEXT("pau")) return {-340, -390, 0};
	return {-800, 390, 0};   // 소은
}
FVector BowlOf(const FString& W)
{
	const FVector S = SeatOf(W);
	if (W == TEXT("boran")) return {-190, -300, 92};
	return S + FVector(0, S.Y > 0 ? -75 : 75, 80);
}

static UMaterialInterface* Mid(const TCHAR* Path, FLinearColor C, float Rough)
{
	UMaterialInterface* Base = LoadObject<UMaterialInterface>(nullptr, Path);
	UMaterialInstanceDynamic* M = UMaterialInstanceDynamic::Create(Base, GetTransientPackage());
	M->SetVectorParameterValue(TEXT("Color"), C);
	M->SetScalarParameterValue(TEXT("Rough"), Rough);
	return M;
}
UMaterialInterface* Flat(FLinearColor C, float R) { return Mid(TEXT("/Game/Mat/M_Flat.M_Flat"), C, R); }
UMaterialInterface* Glow(FLinearColor C, bool bFog) { return Mid(bFog ? TEXT("/Game/Mat/M_Glow.M_Glow") : TEXT("/Game/Mat/M_Sky.M_Sky"), C, 1); }

static UStaticMesh* Mesh(const TCHAR* Kind) { return LoadObject<UStaticMesh>(nullptr, *FString::Printf(TEXT("/Engine/BasicShapes/%s.%s"), Kind, Kind)); }

AStaticMeshActor* Shape(UWorld* W, const TCHAR* Kind, FVector At, FVector Size, UMaterialInterface* M, FRotator Rot, bool bCollide)
{
	AStaticMeshActor* A = W->SpawnActor<AStaticMeshActor>(At, Rot);
	UStaticMeshComponent* C = A->GetStaticMeshComponent();
	C->SetMobility(EComponentMobility::Movable);
	C->SetStaticMesh(Mesh(Kind));
	C->SetMaterial(0, M);
	A->SetActorScale3D(Size / 100.f);
	C->SetCollisionEnabled(bCollide ? ECollisionEnabled::QueryAndPhysics : ECollisionEnabled::NoCollision);
	return A;
}

static UPointLightComponent* Lamp(UWorld* W, FVector At, FLinearColor C, float Candela, float Radius, bool bShadow)
{
	APointLight* L = W->SpawnActor<APointLight>(At, FRotator::ZeroRotator);
	UPointLightComponent* P = L->PointLightComponent;
	P->SetMobility(EComponentMobility::Movable);
	P->SetIntensityUnits(ELightUnits::Candelas);
	P->SetIntensity(Candela); P->SetLightColor(C); P->SetAttenuationRadius(Radius); P->SetCastShadows(bShadow);
	P->SetSourceRadius(6);
	return P;
}

USoundBase* Sound(const FString& N, bool bVoice)
{
	return LoadObject<USoundBase>(nullptr, *FString::Printf(TEXT("/Game/%s/%s.%s"), bVoice ? TEXT("Voice") : TEXT("Sfx"), *N, *N), nullptr, LOAD_NoWarn | LOAD_Quiet);
}

USoundAttenuation* Falloff(float Inner, float Outer)
{
	USoundAttenuation* A = NewObject<USoundAttenuation>();
	A->Attenuation.bAttenuate = true; A->Attenuation.bSpatialize = true;
	A->Attenuation.AttenuationShape = EAttenuationShape::Sphere;
	A->Attenuation.AttenuationShapeExtents = FVector(Inner, 0, 0);
	A->Attenuation.FalloffDistance = Outer;
	A->Attenuation.DistanceAlgorithm = EAttenuationDistanceModel::NaturalSound;
	A->Attenuation.dBAttenuationAtMax = -40;
	return A;
}

AActor* Instanced(UWorld* W, const TCHAR* Kind, UMaterialInterface* M, const TArray<FTransform>& T, bool bCollide, float Cull)
{
	AActor* A = W->SpawnActor<AActor>();
	auto* H = NewObject<UHierarchicalInstancedStaticMeshComponent>(A);
	A->SetRootComponent(H);
	H->SetMobility(EComponentMobility::Movable);
	H->SetStaticMesh(Mesh(Kind)); H->SetMaterial(0, M);
	H->SetCollisionEnabled(bCollide ? ECollisionEnabled::QueryAndPhysics : ECollisionEnabled::NoCollision);
	if (bCollide) H->SetCollisionProfileName(TEXT("BlockAll"));
	H->SetCullDistances(Cull * .8f, Cull);
	H->RegisterComponent();
	H->AddInstances(T, false, true);
	return A;
}

void LayLand(UWorld* W, FBuilt& Out)
{
	for (const auto& A : Out.Land) if (A.IsValid()) A->Destroy();
	Out.Land.Reset();
	const float RoadLength = Out.Size.Length, Many = RoadLength / 20000;
	FRandomStream R(41);
	UMaterialInterface* Dark = Flat({.045f, .032f, .024f}), *Gravel = Flat({.105f, .102f, .094f}, .9f);
	const TCHAR* Cube = TEXT("Cube"), *Cyl = TEXT("Cylinder");
	TArray<FTransform> Slabs, Reeds, Trunks, Branches;
	for (float D = 60; D < RoadLength + 1500; D += 120)
	{
		const FVector A = Road(D), B = Road(D + 120);
		Slabs.Add(FTransform(FRotator((B - A).Rotation().Pitch, (B - A).Rotation().Yaw + R.FRandRange(-5, 5), 0), A + FVector(0, 0, R.FRandRange(-3.5f, -1.5f)), FVector(1.35f, R.FRandRange(2.8f, 3.3f), .08f)));
	}
	Out.Land.Add(Instanced(W, Cube, Gravel, Slabs, false, Out.Size.bSites ? 95000 : 12000));
	// 갈대: 무리로 자라고 길을 비운다
	for (int32 C = 0; C < 900 * Many; ++C)
	{
		const float D = R.FRandRange(500, RoadLength + 2500), Side = R.FRand() < .5f ? -1 : 1;
		const FVector Mid = Road(D) + FVector(0, Side * (330 + FMath::Square(R.FRand()) * 3200), 0);
		for (int32 i = 0; i < 26; ++i)
		{
			FVector P = Mid + FVector(R.FRandRange(-130, 130), R.FRandRange(-130, 130), 0);
			if (FMath::Abs(P.Y - Road(P.X).Y) < 230) continue;
			if (P.X > HillAt + 1500) continue;   // 언덕은 맨땅이다
			// 등 자리 둘레는 베어 두었다
			if (Out.Size.bSites && FVector::Dist2D(P, RoadSide(FMath::Max(1.f, FMath::RoundToFloat(P.X / 5000)) * 5000, 235)) < 420) continue;
			const float H = R.FRandRange(90, 230);
			P.Z = H * .48f + Height(P.X);
			const FRotator Tilt(R.FRandRange(-13, 13), R.FRandRange(0, 360), R.FRandRange(-13, 13));
			if (!Cleared(P, 260)) Reeds.Add(FTransform(Tilt, P, FVector(.022f, .012f, H / 100)));
		}
	}
	Out.Land.Add(Instanced(W, Cube, Flat({.135f, .115f, .062f}, .9f), Reeds, false, 4500));
	// 죽은 나무
	for (int32 i = 0; i < 110 * Many; ++i)
	{
		const float D = R.FRandRange(900, RoadLength + 3000), Side = R.FRand() < .5f ? -1 : 1, H = R.FRandRange(380, 900);
		const FVector P = Road(D) + FVector(0, Side * R.FRandRange(520, 4200), 0);   // 높이는 Road 가 더해 준다
		const bool bSkip = Cleared(P, 520);   // 난수는 그대로 써서 다른 나무 자리는 바뀌지 않게 한다
		const FRotator Lean(R.FRandRange(-7, 7), R.FRandRange(0, 360), R.FRandRange(-7, 7));
		if (!bSkip) Trunks.Add(FTransform(Lean, P + FVector(0, 0, H / 2 - 10), FVector(.22f, .22f, H / 100)));
		for (int32 B = 0; B < 7; ++B)
		{
			const float L = R.FRandRange(90, 260); const FRotator Q(R.FRandRange(25, 65), R.FRandRange(0, 360), 0);
			if (!bSkip) Branches.Add(FTransform(FRotationMatrix::MakeFromZ(Q.Vector()).Rotator(), P + FVector(0, 0, H * R.FRandRange(.45f, .95f)) + Q.Vector() * L * .5f, FVector(.07f, .07f, L / 100)));
		}
	}
	Out.Land.Add(Instanced(W, Cyl, Dark, Trunks, true, 15000)); Out.Land.Add(Instanced(W, Cyl, Dark, Branches, false, 9000));
}

FBuilt Build(UWorld* W, const FLand& Size)
{
	FBuilt Out;
	Out.Size = Size;
	Bend = FBend(); Clear.Reset();
	const float RoadLength = Size.Length;
	UMaterialInterface* Wood = Flat({.105f, .062f, .036f}), *Dark = Flat({.045f, .032f, .024f}), *Plaster = Flat({.20f, .155f, .105f});
	UMaterialInterface* Soil = Flat({.030f, .034f, .032f}, .95f), *Iron = Flat({.02f, .02f, .022f}, .5f);
	const TCHAR* Cube = TEXT("Cube"), *Cyl = TEXT("Cylinder"), *Ball = TEXT("Sphere");

	if (Size.bRing) Shape(W, Cube, {0, 0, -50}, {240000, 240000, 100}, Soil);
	else Shape(W, Cube, {RoadLength / 2, 0, -50}, {RoadLength + 14000, 24000, 100}, Soil);
	HillAt = Size.bSites ? 68200 : 1e9f;
	if (Size.bSites)
	{
		const FVector Foot(HillAt, 0, 0), Top(HillAt + HillRun, 0, HillTop), Along = Top - Foot;
		const FRotator Tilt = Along.Rotation();
		Shape(W, Cube, (Foot + Top) / 2 - Tilt.RotateVector(FVector(0, 0, 50)), {Along.Size() + 10, 24000, 100}, Soil, Tilt);
		Shape(W, Cube, Top + FVector(9000, 0, -50), {18000, 24000, 100}, Soil);
	}
	if (!Size.bRing) LayLand(W, Out);
	if (!Size.bSites && !Size.bRing)
	{
	// 꺼진 등 기둥: 언젠가 켜질 자리
	for (float D = 1500; D < RoadLength; D += 4000)
	{
		const FVector P = Road(D) + FVector(0, 235, 0);
		Shape(W, Cyl, P + FVector(0, 0, 130), {12, 12, 260}, Iron); Shape(W, Cube, P + FVector(0, -28, 255), {6, 60, 6}, Iron, FRotator::ZeroRotator, false);
		Shape(W, Cube, P + FVector(0, -52, 225), {20, 20, 32}, Iron, FRotator::ZeroRotator, false);
	}
	// 길 끝: 무너진 다리목
	for (int32 i = 0; i < 5; ++i) Shape(W, Cube, Road(RoadLength + 250) + FVector(i * 22, -280 + i * 140, 45 + i % 2 * 30), {60, 130, 110}, Dark, FRotator(i * 7, i * 23, i * 5));

	}
	// 주점 12 x 10 m. 문은 +X 쪽 가운데, 폭 1.5 m
	Shape(W, Cube, {-600, 0, -2}, {1240, 1040, 10}, Wood);
	Shape(W, Cube, {-600, 0, 345}, {1300, 1100, 20}, Dark);
	Shape(W, Cube, {-1210, 0, 170}, {20, 1040, 340}, Plaster);
	for (float S : {-1.f, 1.f})
	{
		Shape(W, Cube, {-600, S * 510, 60}, {1240, 20, 120}, Plaster); Shape(W, Cube, {-600, S * 510, 290}, {1240, 20, 100}, Plaster);
		for (float X : {-1150.f, -800.f, -450.f, -60.f}) Shape(W, Cube, {X, S * 510, 170}, {130, 22, 340}, Wood);
		// 정면 벽과 창
		Shape(W, Cube, {0, S * 297, 60}, {20, 445, 120}, Plaster); Shape(W, Cube, {0, S * 297, 290}, {20, 445, 100}, Plaster);
		for (float Y : {110.f, 480.f}) Shape(W, Cube, {0, S * Y, 170}, {24, 70, 340}, Wood);
	}
	Shape(W, Cube, {0, 0, 290}, {22, 170, 110}, Wood);
	for (float X = -1100; X < 0; X += 220) Shape(W, Cube, {X, 0, 318}, {22, 1020, 34}, Dark, FRotator::ZeroRotator, false);
	// 지붕과 굴뚝
	for (float S : {-1.f, 1.f}) Shape(W, Cube, {-600, S * 300, 470}, {1400, 690, 18}, Dark, FRotator(0, 0, S * 22));
	// 식탁, 의자, 조리대
	for (float Y : {290.f, -290.f}) { Shape(W, Cube, {Y > 0 ? -530.f : -480.f, Y, 72}, {Y > 0 ? 780.f : 300.f, 80, 8}, Wood); Shape(W, Cube, {Y > 0 ? -530.f : -480.f, Y, 35}, {Y > 0 ? 700.f : 220.f, 12, 70}, Dark); }
	Shape(W, Cube, {-930, -400, 45}, {320, 90, 90}, Wood); Shape(W, Cube, {-190, -310, 43}, {70, 70, 86}, Dark);
	// 난로
	Shape(W, Cube, {-1170, 0, 110}, {70, 260, 220}, Flat({.07f, .066f, .062f})); Shape(W, Cube, {-1128, 0, 45}, {30, 130, 80}, Flat({.004f, .003f, .003f}));
	for (int32 i = 0; i < 4; ++i) Shape(W, Cyl, {-1106.f + i * 3, -36.f + i * 24, 20}, {13, 13, 62}, Glow({2.6f, .62f, .10f}), FRotator(70, 60 + i * 40, 0), false);
	Out.Fire = Lamp(W, {-1065, 0, 75}, {1, .50f, .20f}, 15, 1700, true);
	Lamp(W, {-560, 0, 265}, {1, .62f, .31f}, 7, 1300, true); Shape(W, Ball, {-560, 0, 275}, {13, 13, 17}, Glow({6, 3.3f, 1.3f}), FRotator::ZeroRotator, false);
	// 문밖 등: 길 어디서나 보이는 집
	Lamp(W, {70, 0, 265}, {1, .58f, .27f}, 26, 3200, true); Shape(W, Ball, {50, 0, 262}, {20, 20, 27}, Glow({22, 11, 4}), FRotator::ZeroRotator, false);
	// 문, 등 걸이, 국 그릇
	Out.Door = Shape(W, Cube, {0, 0, 117}, {12, 150, 234}, Dark);
	Out.Hook = Shape(W, Ball, HookSpot(), {17, 17, 24}, Glow({7, 3.8f, 1.5f}), FRotator::ZeroRotator, false);
	UMaterialInterface* Clay = Flat({.36f, .20f, .11f}, .5f);
	for (int32 i = 0; i < 5; ++i) Out.Bowls.Add(Shape(W, Cyl, {-1040.f + i * 52, -385, 95}, {24, 24, 10}, Clay, FRotator::ZeroRotator, false));

	// 하늘: 검은 해와 누운 왕의 윤곽
	const FVector Sun(60000, 9000, 19500);
	const FRotator ToUs = FRotationMatrix::MakeFromZ(-Sun.GetSafeNormal()).Rotator();
	AStaticMeshActor* Corona = Shape(W, TEXT("Plane"), Sun, {17000, 17000, 100}, LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/Mat/M_Corona.M_Corona")), ToUs, false);
	Corona->GetStaticMeshComponent()->SetCastShadow(false);
	Out.Corona = Corona; Out.Sky.Emplace(Corona, Sun);
	UMaterialInterface* Giant = Glow({.004f, .006f, .009f}, false);
	const FVector G(52000, -15000, -500);
	struct FPart { FVector At, Size; }; const FPart Parts[] = {{{0, 0, 2600}, {9000, 21000, 9000}}, {{0, 12500, 3300}, {8000, 8200, 9600}}, {{0, 16000, 3000}, {5000, 2600, 5200}}, {{0, -14500, 1200}, {8000, 17000, 6800}}, {{-3000, 3000, 800}, {5000, 15000, 4200}}, {{0, -24500, 1000}, {6000, 5200, 9600}}};
	for (const FPart& P : Parts)
	{
		AStaticMeshActor* A = Shape(W, Ball, G + P.At, P.Size, Giant, FRotator::ZeroRotator, false);
		A->GetStaticMeshComponent()->SetCastShadow(false);
		Out.Sky.Emplace(A, G + P.At);
	}

	ADirectionalLight* Moon = W->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator(-24, 188, 0));
	Moon->GetLightComponent()->SetMobility(EComponentMobility::Movable); Moon->GetLightComponent()->SetIntensity(.11f); Moon->GetLightComponent()->SetLightColor(FLinearColor(.52f, .70f, 1));
	ADirectionalLight* Fill = W->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator(-70, 20, 0));
	Fill->GetLightComponent()->SetMobility(EComponentMobility::Movable); Fill->GetLightComponent()->SetIntensity(.028f); Fill->GetLightComponent()->SetLightColor(FLinearColor(.45f, .62f, 1)); Fill->GetLightComponent()->SetCastShadows(false);
	CastChecked<UDirectionalLightComponent>(Moon->GetLightComponent())->SetForwardShadingPriority(1);

	Out.Fill = Fill->GetLightComponent();

	AExponentialHeightFog* Fog = W->SpawnActor<AExponentialHeightFog>(FVector(0, 0, 0), FRotator::ZeroRotator);
	UExponentialHeightFogComponent* F = Fog->GetComponent();
	F->SetFogDensity(.028f); F->SetFogHeightFalloff(.08f); F->SetFogInscatteringColor(FLinearColor(.0125f, .0185f, .026f));
	F->SetVolumetricFog(true); F->SetVolumetricFogScatteringDistribution(.35f); F->SetVolumetricFogExtinctionScale(1.0f); F->SetVolumetricFogDistance(6000);

	APostProcessVolume* PP = W->SpawnActor<APostProcessVolume>();
	PP->bUnbound = true;
	FPostProcessSettings& S = PP->Settings;
	S.bOverride_AutoExposureMethod = true; S.AutoExposureMethod = AEM_Manual;
	S.bOverride_AutoExposureApplyPhysicalCameraExposure = true; S.AutoExposureApplyPhysicalCameraExposure = false;
	S.bOverride_AutoExposureBias = true; S.AutoExposureBias = 1.6f;
	S.bOverride_BloomIntensity = true; S.BloomIntensity = .8f;
	S.bOverride_VignetteIntensity = true; S.VignetteIntensity = .55f;
	S.bOverride_FilmGrainIntensity = true; S.FilmGrainIntensity = .18f;
	return Out;
}

void MoveSky(const FBuilt& B, float X)
{
	for (const auto& P : B.Sky) if (P.Key.IsValid()) P.Key->SetActorLocation(P.Value + FVector(FMath::Max(0.f, X), 0, 0));
}
void MoveSky2D(const FBuilt& B, const FVector& At)
{
	for (const auto& P : B.Sky) if (P.Key.IsValid()) P.Key->SetActorLocation(P.Value + FVector(At.X, At.Y, 0));
}
}
