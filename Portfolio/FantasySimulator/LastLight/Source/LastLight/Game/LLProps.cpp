#include "Game/LLProps.h"
#include "Components/AudioComponent.h"
#include "Components/HierarchicalInstancedStaticMeshComponent.h"
#include "Components/PointLightComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/World.h"
#include "Game/LLWorld.h"
#include "GameFramework/PlayerController.h"
#include "Kismet/GameplayStatics.h"
#include "Sound/SoundAttenuation.h"

static UStaticMesh* Mesh(const TCHAR* Kind) { return LoadObject<UStaticMesh>(nullptr, *FString::Printf(TEXT("/Engine/BasicShapes/%s.%s"), Kind, Kind)); }

static UStaticMeshComponent* Part(AActor* A, USceneComponent* To, const TCHAR* Kind, FVector At, FVector SizeCm, UMaterialInterface* M, FRotator Rot = FRotator::ZeroRotator)
{
	auto* C = NewObject<UStaticMeshComponent>(A);
	C->SetMobility(EComponentMobility::Movable);
	C->SetStaticMesh(Mesh(Kind)); C->SetMaterial(0, M);
	C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	C->SetupAttachment(To);
	C->SetRelativeLocationAndRotation(At, Rot); C->SetRelativeScale3D(SizeCm / 100);
	C->RegisterComponent();
	return C;
}

// ---------- 등 ----------

ALLLamp::ALLLamp()
{
	PrimaryActorTick.bCanEverTick = true;
	SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root")));
	Pole = CreateDefaultSubobject<USceneComponent>(TEXT("Pole")); Pole->SetupAttachment(RootComponent);
	Light = CreateDefaultSubobject<UPointLightComponent>(TEXT("Light")); Light->SetupAttachment(Pole);
	Light->SetRelativeLocation(FVector(0, -55, 232));
	Light->SetIntensityUnits(ELightUnits::Candelas); Light->SetIntensity(0);
	Light->SetAttenuationRadius(3000); Light->SetSourceRadius(8); Light->SetLightColor(FLinearColor(1, .61f, .30f)); Light->SetCastShadows(false);
	Light->SetVisibility(false);
}

void ALLLamp::Setup(int32 I)
{
	Index = I;
	UMaterialInterface* Wood = LLWorld::Flat({.12f, .07f, .04f}), *Iron = LLWorld::Flat({.02f, .02f, .022f}, .5f);
	Stones = Part(this, RootComponent, TEXT("Cylinder"), {0, 0, 3}, {70, 70, 10}, LLWorld::Flat({.17f, .165f, .15f}));
	const float H = 262 + (I * 7) % 5 * 6;   // 바루가 깎은 기둥은 길이가 다 다르다
	Post.Add(Part(this, Pole, TEXT("Cylinder"), {0, 0, H / 2}, {13, 13, H}, Wood));
	Post.Add(Part(this, Pole, TEXT("Cube"), {0, -28, 256}, {6, 66, 6}, Wood));
	Post.Add(Part(this, Pole, TEXT("Cube"), {0, -55, 247}, {24, 24, 4}, Iron));
	Post.Add(Part(this, Pole, TEXT("Cube"), {0, -55, 213}, {22, 22, 4}, Iron));
	Bulb = Part(this, Pole, TEXT("Sphere"), {0, -55, 230}, {15, 15, 22}, LLWorld::Glow({10, 5.2f, 1.9f}, false));
	Bulb->SetCastShadow(false);

	FRandomStream R(900 + I);
	auto Plants = [&](const TCHAR* Kind, FLinearColor C, int32 N, bool bFlower)
	{
		auto* P = NewObject<UHierarchicalInstancedStaticMeshComponent>(this);
		P->SetMobility(EComponentMobility::Movable);
		P->SetStaticMesh(Mesh(Kind)); P->SetMaterial(0, LLWorld::Flat(C, .9f));
		P->SetCollisionEnabled(ECollisionEnabled::NoCollision); P->SetCastShadow(false);
		P->SetCullDistances(14000, 20000);
		P->SetupAttachment(RootComponent); P->RegisterComponent();
		TArray<FTransform> T;
		for (int32 i = 0; i < N; ++i)
		{
			const float A = R.FRandRange(0, 2 * PI), D = 60 + 1500 * FMath::Sqrt(R.FRand());
			const FVector At(FMath::Cos(A) * D, FMath::Sin(A) * D, 0);
			if (At.Y < -70 && At.Y > -400) continue;   // 길 위에는 나지 않는다
			const float Tall = R.FRandRange(14, 46) * FMath::GetMappedRangeValueClamped(FVector2D(300, 1500), FVector2D(1, .45f), D);
			if (bFlower) T.Add(FTransform(FRotator::ZeroRotator, At + FVector(0, 0, Tall), FVector(R.FRandRange(.05f, .10f))));
			else T.Add(FTransform(FRotator(R.FRandRange(-20, 20), R.FRandRange(0, 360), R.FRandRange(-20, 20)), At + FVector(0, 0, Tall * .45f), FVector(.035f, .012f, Tall / 100)));
		}
		P->AddInstances(T, false, false);
		P->SetVisibility(false);
		return P;
	};
	Grass = Plants(TEXT("Cube"), {.075f, .21f, .05f}, 1500, false);
	Bloom = Plants(TEXT("Sphere"), I % 2 ? FLinearColor(.75f, .62f, .30f) : FLinearColor(.45f, .52f, .80f), 110, true);
	Show(ELLLamp::Hole, true);
}

void ALLLamp::Place(const FVector& At, float Yaw) { SetActorLocationAndRotation(At, FRotator(0, Yaw, 0)); }
void ALLLamp::SetShadow(bool b) { if (Light->CastShadows != b) Light->SetCastShadows(b); }

void ALLLamp::Show(ELLLamp S, bool bInstant)
{
	const bool bWas = State == ELLLamp::Lit;
	State = S;
	Pole->SetVisibility(S != ELLLamp::Hole, true);
	Light->SetVisibility(S == ELLLamp::Lit); Bulb->SetVisibility(S == ELLLamp::Lit);
	if (S == ELLLamp::Post && !bInstant) { Rise = 0; Knocks = 0; }
	if (bInstant || S == ELLLamp::Lit || S == ELLLamp::Out) Rise = S == ELLLamp::Hole ? 0 : 1;
	if (S != ELLLamp::Lit) { Glow = 0; if (S != ELLLamp::Out) Grow = 0; if (Bugs) { Bugs->Stop(); Bugs = nullptr; } }
	else
	{
		if (bInstant) { Glow = 1; Grow = 1; }
		if (!bWas) Bugs = UGameplayStatics::SpawnSoundAtLocation(this, LLWorld::Sound(TEXT("bugs")), GetActorLocation() + FVector(0, 250, 30), FRotator::ZeroRotator, .5f, FMath::FRandRange(.92f, 1.08f), 0, LLWorld::Falloff(500, 2600));
	}
	// 한 번 켠 자리의 풀은 등이 꺼져도 남는다. 다만 어두워서 보이지 않는다.
	const bool bPlants = S == ELLLamp::Lit || (S == ELLLamp::Out && Grow > 0);
	Grass->SetVisibility(bPlants); Bloom->SetVisibility(bPlants);
	Pole->SetRelativeRotation(FRotator(0, 0, Rise >= 1 ? 0 : 60));
}

void ALLLamp::Tick(float Dt)
{
	Super::Tick(Dt);
	Time += Dt;
	if (State == ELLLamp::Post && Rise < 1)
	{
		// 비스듬히 꽂고 세 번 박아 세운다
		Rise = FMath::Min(1.f, Rise + Dt / 1.4f);
		const int32 K = FMath::FloorToInt(Rise * 3.99f);
		if (K > Knocks) { Knocks = K; UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(TEXT("hammer")), GetActorLocation(), 1, FMath::FRandRange(.94f, 1.06f), 0, LLWorld::Falloff(400, 5000)); }
		const float Steps[] = {60, 34, 12, 0};
		Pole->SetRelativeRotation(FMath::RInterpTo(Pole->GetRelativeRotation(), FRotator(0, 0, Rise >= 1 ? 0 : Steps[FMath::Min(K, 3)]), Dt, 18));
		if (Rise >= 1) Pole->SetRelativeRotation(FRotator::ZeroRotator);
	}
	if (State != ELLLamp::Lit) return;
	Glow = FMath::FInterpTo(Glow, 1, Dt, 1.4f);
	if (Grow < 1)
	{
		Grow = FMath::Min(1.f, Grow + Dt / 4.5f);
		const float S = FMath::InterpEaseOut(.02f, 1.f, Grow, 2.2f);
		Grass->SetRelativeScale3D(FVector(1, 1, S)); Bloom->SetRelativeScale3D(FVector(1, 1, S));
	}
	Light->SetIntensity(46 * Glow * (1 + .04f * FMath::Sin(Time * 7 + Index * 2) + .03f * FMath::Sin(Time * 17 + Index)));
	// 멀리서도 점으로 남아 집까지 줄이 이어져 보이게 한다
	if (const APlayerController* C = GetWorld()->GetFirstPlayerController(); C && C->PlayerCameraManager)
	{
		const float D = FVector::Dist(C->PlayerCameraManager->GetCameraLocation(), Bulb->GetComponentLocation());
		const float K = FMath::Max(1.f, D * .0048f / 15) * (.3f + .7f * Glow);
		Bulb->SetRelativeScale3D(FVector(.15f, .15f, .22f) * K);
	}
}

// ---------- 수레 ----------

ALLCart::ALLCart()
{
	PrimaryActorTick.bCanEverTick = true;
	SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root")));
}

void ALLCart::Setup()
{
	UMaterialInterface* Wood = LLWorld::Flat({.14f, .085f, .05f}), *Dark = LLWorld::Flat({.05f, .035f, .025f});
	Part(this, RootComponent, TEXT("Cube"), {0, 0, 52}, {170, 84, 7}, Wood);
	for (float S : {-1.f, 1.f})
	{
		Part(this, RootComponent, TEXT("Cube"), {0, S * 41, 66}, {170, 4, 22}, Wood);
		Part(this, RootComponent, TEXT("Cylinder"), {140, S * 30, 66}, {5, 5, 130}, Dark, FRotator(90 - 8, 0, 0));
		Wheels.Add(Part(this, RootComponent, TEXT("Cylinder"), {-12, S * 50, 38}, {76, 76, 7}, Dark, FRotator(0, 0, 90)));
	}
	Part(this, RootComponent, TEXT("Cylinder"), {203, 0, 75}, {5, 5, 66}, Dark, FRotator(0, 0, 90));
	for (int32 i = 0; i < FLLLamps::CartMax; ++i)
		Posts.Add(Part(this, RootComponent, TEXT("Cylinder"), {-25.f - i % 3 * 7, -27.f + i % 5 * 13.5f, 63.f + i / 5 * 13}, {12, 12, 255}, Wood, FRotator(90, 0, 0)));
	ShowPosts(0);
}

void ALLCart::ShowPosts(int32 N) { for (int32 i = 0; i < Posts.Num(); ++i) Posts[i]->SetVisibility(i < N); }

void ALLCart::Tick(float Dt)
{
	Super::Tick(Dt);
	if (!Puller.IsValid()) { if (Creak) { Creak->Stop(); Creak = nullptr; } return; }
	// 손잡이가 끄는 사람 손에 오도록 뒤를 따라간다
	const FVector P = Puller->GetActorLocation() * FVector(1, 1, 0), Here = GetActorLocation();
	FVector D = P - Here;
	const float Dist = D.Size2D(), Move = FMath::Max(0.f, Dist - 215);
	if (Dist > 1)
	{
		SetActorRotation(FMath::RInterpTo(GetActorRotation(), FRotator(0, D.Rotation().Yaw, 0), Dt, 5));
		FVector To = Here + D.GetSafeNormal2D() * Move;
		To.Z = LLWorld::Height(To.X);
		SetActorLocation(To);
	}
	Roll += Move / 38 * 180 / PI;
	for (UStaticMeshComponent* W : Wheels) W->SetRelativeRotation(FQuat(FVector::RightVector, FMath::DegreesToRadians(Roll)) * FQuat(FRotator(0, 0, 90)));
	const bool bMoving = Move > 20 * Dt;
	if (bMoving && !Creak) Creak = UGameplayStatics::SpawnSoundAttached(LLWorld::Sound(TEXT("creak")), RootComponent, NAME_None, FVector::ZeroVector, EAttachLocation::KeepRelativeOffset, false, .45f, 1, 0, LLWorld::Falloff(300, 2500));
	if (Creak) Creak->SetVolumeMultiplier(bMoving ? .45f : .01f);
}

// ---------- 수레거미 ----------

ALLSpider::ALLSpider()
{
	PrimaryActorTick.bCanEverTick = true;
	SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root")));
	Body = CreateDefaultSubobject<USceneComponent>(TEXT("Body")); Body->SetupAttachment(RootComponent);
}

void ALLSpider::Setup()
{
	// 서리 낀 검은 몸. 사람 둘을 눕힌 만큼 넓다.
	UMaterialInterface* Hide = LLWorld::Flat({.035f, .04f, .048f}, .45f), *Frost = LLWorld::Flat({.20f, .24f, .28f}, .35f);
	UMaterialInterface* Wood = LLWorld::Flat({.10f, .06f, .035f}), *Brass = LLWorld::Flat({.55f, .38f, .10f}, .3f), *Iron = LLWorld::Flat({.02f, .02f, .022f}, .5f);
	Part(this, Body, TEXT("Sphere"), {0, 0, 0}, {300, 230, 120}, Hide);
	Part(this, Body, TEXT("Sphere"), {-20, 0, 40}, {240, 180, 50}, Frost);
	Part(this, Body, TEXT("Sphere"), {170, 0, -15}, {110, 95, 80}, Hide);
	for (int32 i = 0; i < 4; ++i)
		Part(this, Body, TEXT("Sphere"), {215, -27.f + i * 18, 5.f + (i % 2) * 12}, {9, 9, 9}, LLWorld::Glow({.9f, 1.4f, 2.2f}))->SetCastShadow(false);
	// 집안 표시: 바퀴마다 다른 색 띠
	const FLinearColor Marks[] = {{.40f, .08f, .05f}, {.05f, .20f, .08f}, {.06f, .09f, .30f}, {.42f, .40f, .36f}, {.38f, .26f, .05f}, {.20f, .06f, .22f}, {.05f, .22f, .24f}, {.30f, .14f, .07f}};
	for (int32 i = 0; i < FLLLamps::CartMax; ++i)
	{
		const float A = i * 2 * PI / 8;
		auto* Hub = NewObject<USceneComponent>(this);
		Hub->SetupAttachment(Body); Hub->RegisterComponent();
		Hub->SetRelativeLocation(FVector(FMath::Cos(A) * 95, FMath::Sin(A) * 75, 85));
		Hub->SetRelativeRotation(FRotator(0, FMath::RadiansToDegrees(A) + 90, 0));
		auto* Spin = NewObject<USceneComponent>(this);
		Spin->SetupAttachment(Hub); Spin->RegisterComponent();
		Part(this, Spin, TEXT("Cylinder"), {0, 0, 0}, {82, 82, 6}, Wood, FRotator(0, 0, 90));
		// 바퀴살이 판 밖으로 나와야 바퀴로 보인다
		Part(this, Spin, TEXT("Cube"), {0, 0, 0}, {78, 12, 6}, Iron);
		Part(this, Spin, TEXT("Cube"), {0, 0, 0}, {6, 12, 78}, Iron);
		Part(this, Spin, TEXT("Cylinder"), {0, 0, 0}, {16, 16, 14}, Iron, FRotator(0, 0, 90));
		Part(this, Spin, TEXT("Cube"), {30, 4, 0}, {14, 3, 10}, LLWorld::Flat(Marks[i]));
		Part(this, Hub, TEXT("Sphere"), {0, 9, 44}, {11, 11, 11}, Brass);
		Hooks.Add(Part(this, Hub, TEXT("Cylinder"), {18, 6, 0}, {5, 5, 62}, Iron, FRotator(0, 0, 35)));
		Hooks.Last()->SetVisibility(false);
		Wheels.Add(Spin);
	}
	for (int32 i = 0; i < 16; ++i) Legs.Add(Part(this, RootComponent, TEXT("Cylinder"), FVector::ZeroVector, {9, 9, 100}, i % 2 ? Hide : Frost));
	Stuck.Init(false, FLLLamps::CartMax);
	Creak = UGameplayStatics::SpawnSoundAttached(LLWorld::Sound(TEXT("creak")), RootComponent, NAME_None, FVector::ZeroVector, EAttachLocation::KeepRelativeOffset, false, .6f, .7f, 0, LLWorld::Falloff(500, 4500));
	Pose(0);
}

void ALLSpider::StopWheel(int32 I)
{
	if (!Stuck.IsValidIndex(I)) return;
	Stuck[I] = true; Hooks[I]->SetVisibility(true);
}

void ALLSpider::Buck(const FVector& From)
{
	BuckDir = (GetActorLocation() - From).GetSafeNormal2D();
	BuckLeft = .5f; Frozen = 0; Shy = 2.5f; Mode = EMode::Circle;
}

void ALLSpider::Bind() { Mode = EMode::Down; Frozen = 0; if (Creak) Creak->FadeOut(1.5f, 0); }
void ALLSpider::Run(const FVector& Away) { Flee = Away; Mode = EMode::Away; Frozen = 0; SetLifeSpan(12); }

static void Bone(UStaticMeshComponent* C, const FVector& A, const FVector& B)
{
	const FVector D = B - A;
	C->SetWorldLocationAndRotation((A + B) / 2, FRotationMatrix::MakeFromZ(D).Rotator());
	C->SetWorldScale3D(FVector(.09f, .09f, D.Size() / 100));
}

void ALLSpider::Pose(float Dt)
{
	// 다리 여덟: 엉덩이에서 위로 꺾여 무릎, 다시 땅으로. 걸을 때 번갈아 든다.
	Low = FMath::FInterpTo(Low, Mode == EMode::Down ? 1 : 0, Dt, 1.5f);
	const float H = FMath::Lerp(165.f, 55.f, Low);
	Body->SetRelativeLocation(FVector(0, 0, H + (Frozen > 0 ? FMath::Sin(Gait * 40) * 2 : FMath::Sin(Gait * 2) * 6)));
	const FTransform T = GetActorTransform();
	for (int32 i = 0; i < 8; ++i)
	{
		const float Side = i < 4 ? 1 : -1, Along = (i % 4) - 1.5f;
		const float Phase = Gait + (i % 2) * PI + (i < 4 ? 0 : PI / 2);
		const float Lift = Mode == EMode::Down || Frozen > 0 ? 0 : FMath::Max(0.f, FMath::Sin(Phase)) * 45;
		const float Reach = FMath::Lerp(330.f, 250.f, Low);
		const FVector Hip(Along * 55, Side * 70, H);
		const FVector Foot(Along * 150 + FMath::Cos(Phase) * (Moved > 1 ? 40 : 0), Side * Reach, Lift - 5);
		const FVector Knee = (Hip + Foot) / 2 + FVector(Along * 20, Side * 40, FMath::Lerp(150.f, 40.f, Low));
		Bone(Legs[i * 2], T.TransformPosition(Hip), T.TransformPosition(Knee));
		Bone(Legs[i * 2 + 1], T.TransformPosition(Knee), T.TransformPosition(Foot));
	}
}

void ALLSpider::Tick(float Dt)
{
	Super::Tick(Dt);
	const FVector Here = GetActorLocation();
	FVector To = Here;
	float S = 0;
	Shy -= Dt;
	if (BuckLeft > 0) { BuckLeft -= Dt; To = Here + BuckDir * 600 * Dt; S = 600; }
	else if (Frozen > 0) Frozen -= Dt;
	else if (Mode == EMode::Circle)
	{
		Angle += Speed / Ring * Dt;
		const FVector On = Home + FVector(FMath::Cos(Angle) * Ring, FMath::Sin(Angle) * Ring * .6f, 0);
		const FVector D = (On - Here) * FVector(1, 1, 0);
		To = Here + D.GetClampedToMaxSize(Speed * 1.3f * Dt); S = Speed;
	}
	else if (Mode == EMode::Charge)
	{
		ChargeLeft -= Dt;
		if (!Target.IsValid() || ChargeLeft <= 0) Mode = EMode::Circle;
		else { To = Here + (Target->GetActorLocation() - Here).GetSafeNormal2D() * 680 * Dt; S = 680; }
	}
	else if (Mode == EMode::Away) { To = Here + (Flee - Here).GetSafeNormal2D() * 720 * Dt; S = 720; }
	Moved = FVector::Dist2D(To, Here) / FMath::Max(Dt, 1e-4f);
	if (Moved > 1)
	{
		To.Z = LLWorld::Height(To.X);
		SetActorRotation(FMath::RInterpTo(GetActorRotation(), FRotator(0, (To - Here).Rotation().Yaw, 0), Dt, 5));
		SetActorLocation(To);
		Gait += Dt * S / 55;
		Roll += Dt * S / 41 * 180 / PI;
		// 걸음마다 바퀴 방울이 서로 어긋나게 울린다
		if ((BellLeft -= Dt) <= 0) { BellLeft = FMath::FRandRange(.35f, .8f); UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(FMath::RandBool() ? TEXT("bell2") : TEXT("bell1")), Here + FVector(0, 0, 200), .22f, FMath::FRandRange(1.3f, 1.8f), 0, LLWorld::Falloff(400, 3500)); }
	}
	for (int32 i = 0; i < Wheels.Num(); ++i) if (!Stuck[i]) Wheels[i]->SetRelativeRotation(FQuat(FVector::RightVector, FMath::DegreesToRadians(Roll * (1 + i % 3 * .15f))));
	if (Creak) Creak->SetVolumeMultiplier(Moved > 1 ? .6f : .01f);
	Pose(Dt);
}
