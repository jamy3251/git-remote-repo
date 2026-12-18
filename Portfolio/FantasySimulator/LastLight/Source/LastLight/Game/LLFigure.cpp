#include "Game/LLFigure.h"
#include "Animation/AnimSequence.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "Game/LLWorld.h"
#include "Kismet/GameplayStatics.h"
#include "Sound/SoundAttenuation.h"

ALLFigure::ALLFigure()
{
	PrimaryActorTick.bCanEverTick = true;
	SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root")));
	Body = CreateDefaultSubobject<USkeletalMeshComponent>(TEXT("Body"));
	Body->SetupAttachment(RootComponent);
	Body->SetRelativeRotation(FRotator(0, -90, 0));
	Body->SetCollisionEnabled(ECollisionEnabled::NoCollision);
}

UStaticMeshComponent* ALLFigure::Wear(const TCHAR* Kind, FName Bone, FVector Off, FVector Size, FLinearColor C, FRotator Rot)
{
	auto* M = NewObject<UStaticMeshComponent>(this);
	M->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, *FString::Printf(TEXT("/Engine/BasicShapes/%s.%s"), Kind, Kind)));
	M->SetMaterial(0, LLWorld::Flat(C));
	M->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	M->SetupAttachment(Body, Bone);
	M->RegisterComponent();
	// 뼈의 축은 제각각이라 몸 기준으로 놓은 뒤 붙인 채 둔다.
	const FVector Base = Body->GetBoneLocation(Bone);
	M->SetWorldLocationAndRotation(Base + GetActorRotation().RotateVector(Off) * GetActorScale3D().Z, GetActorRotation() + Rot);
	M->SetWorldScale3D(Size / 100.f * GetActorScale3D().Z);
	return M;
}

void ALLFigure::Setup(const FString& InWho, bool bInSteps)
{
	Who = InWho; bSteps = bInSteps;
	static const TSet<FString> Men = {TEXT("baru"), TEXT("boran"), TEXT("deoksan"), TEXT("yeonho"), TEXT("garam"), TEXT("seorim"), TEXT("kum"), TEXT("dengi"), TEXT("duru"), TEXT("galmae"), TEXT("neoul")};
	const bool bMan = Men.Contains(Who);
	Body->SetSkeletalMesh(LoadObject<USkeletalMesh>(nullptr, bMan ? TEXT("/Game/Characters/Mannequins/Meshes/SKM_Manny_Simple.SKM_Manny_Simple") : TEXT("/Game/Characters/Mannequins/Meshes/SKM_Quinn_Simple.SKM_Quinn_Simple")));
	for (const TCHAR* P : {TEXT("Unarmed/MM_Idle.MM_Idle"), TEXT("Unarmed/Walk/MF_Unarmed_Walk_Fwd.MF_Unarmed_Walk_Fwd"), TEXT("Unarmed/Jog/MF_Unarmed_Jog_Fwd.MF_Unarmed_Jog_Fwd"), TEXT("Death/MM_Death_Back_01.MM_Death_Back_01")})
		Anims.Add(LoadObject<UAnimSequence>(nullptr, *(FString(TEXT("/Game/Characters/Mannequins/Anims/")) + P)));
	StepFall = LLWorld::Falloff(250, 2600);

	struct FLook { FLinearColor Cloth, Skin, Mark; float Scale; };
	const TMap<FString, FLook> Looks = {
		{TEXT("baru"), {{.12f, .05f, .025f}, {.13f, .17f, .085f}, {.28f, .062f, .035f}, 1.02f}},
		{TEXT("boran"), {{.075f, .07f, .08f}, {.17f, .12f, .09f}, {.15f, .12f, .05f}, 1.18f}},
		{TEXT("nuri"), {{.035f, .085f, .03f}, {.30f, .19f, .13f}, {.50f, .32f, .045f}, .93f}},
		{TEXT("haeon"), {{.11f, .115f, .12f}, {.30f, .20f, .14f}, {.05f, .10f, .22f}, .96f}},
		{TEXT("deoksan"), {{.07f, .06f, .055f}, {.27f, .18f, .13f}, {.42f, .41f, .39f}, .97f}},
		{TEXT("yeoul"), {{.055f, .085f, .105f}, {.28f, .18f, .13f}, {.09f, .05f, .03f}, .98f}},
		{TEXT("soeun"), {{.03f, .05f, .095f}, {.29f, .19f, .13f}, {.035f, .13f, .33f}, .97f}},
		{TEXT("yeondu"), {{.10f, .085f, .035f}, {.26f, .17f, .12f}, {.20f, .30f, .07f}, 1.0f}},
		{TEXT("yeonho"), {{.09f, .075f, .03f}, {.25f, .17f, .12f}, {.20f, .30f, .07f}, .99f}},
		{TEXT("pau"), {{.13f, .045f, .02f}, {.24f, .15f, .10f}, {.05f, .04f, .035f}, .96f}},
		// 종마루: 바랜 회청색 옷. 은결은 종 줄을 감은 손
		{TEXT("eungyeol"), {{.06f, .07f, .09f}, {.27f, .18f, .13f}, {.30f, .22f, .08f}, 1.0f}},
		{TEXT("garam"), {{.08f, .09f, .11f}, {.30f, .20f, .14f}, {.04f, .03f, .02f}, .80f}},
		{TEXT("seorim"), {{.11f, .03f, .03f}, {.26f, .17f, .12f}, {.33f, .28f, .12f}, 1.04f}},
		// 버들밭 오크: 잿빛 녹색 살갗, 크고 넓다
		{TEXT("tuga"), {{.09f, .07f, .03f}, {.07f, .10f, .055f}, {.25f, .20f, .10f}, 1.22f}},
		{TEXT("kum"), {{.08f, .065f, .03f}, {.08f, .11f, .06f}, {.25f, .20f, .10f}, .95f}},
		{TEXT("oreu"), {{.05f, .07f, .04f}, {.06f, .085f, .05f}, {.40f, .40f, .36f}, 1.05f}},
		{TEXT("dengi"), {{.10f, .05f, .03f}, {.07f, .095f, .05f}, {.06f, .05f, .04f}, 1.25f}},
		// 여울 나루: 물빛 옷과 주황 끈
		{TEXT("mulsae"), {{.03f, .06f, .08f}, {.26f, .17f, .12f}, {.45f, .20f, .05f}, 1.0f}},
		{TEXT("duru"), {{.12f, .09f, .03f}, {.25f, .16f, .11f}, {.45f, .20f, .05f}, 1.08f}},
		{TEXT("danbi"), {{.05f, .05f, .07f}, {.28f, .19f, .13f}, {.36f, .34f, .30f}, .97f}},
		{TEXT("galmae"), {{.03f, .06f, .08f}, {.27f, .18f, .13f}, {.45f, .20f, .05f}, .82f}},
		// 바늘솔 숲: 검푸른 옷, 창백한 얼굴
		{TEXT("sori"), {{.015f, .04f, .03f}, {.33f, .27f, .22f}, {.05f, .12f, .22f}, .95f}},
		{TEXT("neoul"), {{.02f, .035f, .03f}, {.30f, .25f, .21f}, {.42f, .42f, .40f}, 1.06f}},
		{TEXT("darae"), {{.02f, .045f, .03f}, {.33f, .27f, .22f}, {.05f, .12f, .22f}, .80f}}};
	const FLook L = Looks.FindChecked(Who);
	SetActorScale3D(FVector(L.Scale));
	UMaterialInterface* Cloth = LLWorld::Flat(L.Cloth, .9f);
	for (int32 i = 0; i < Body->GetNumMaterials(); ++i) Body->SetMaterial(i, Cloth);
	Pose(EPose::Idle); Body->TickAnimation(0, false); Body->RefreshBoneTransforms();
	// 외투: 목에서 무릎까지 덮는다
	Wear(TEXT("Cone"), TEXT("pelvis"), {0, 0, 0}, {80, 92, 165}, L.Cloth);
	Wear(TEXT("Cone"), TEXT("neck_01"), {0, 0, -13}, {64, 80, 56}, L.Cloth * .7f);
	for (float S : {-1.f, 1.f}) Wear(TEXT("Sphere"), TEXT("head"), {12.2f, S * 3.6f, 9}, {2.4f, 2.6f, 2.6f}, {.004f, .003f, .003f});
	// 얼굴 자리와 사람마다 하나씩 알아볼 물건
	Wear(TEXT("Sphere"), TEXT("head"), {4, 0, 8}, {17, 17, 23}, L.Skin);
	if (Who == TEXT("soeun")) { Wear(TEXT("Sphere"), TEXT("neck_01"), {1, 0, 3}, {27, 29, 14}, L.Mark); Wear(TEXT("Cube"), TEXT("spine_03"), {12, 9, -6}, {4, 9, 42}, L.Mark); Wear(TEXT("Cube"), TEXT("pelvis"), {2, -22, 4}, {28, 11, 24}, {.16f, .085f, .04f}); }
	if (Who == TEXT("haeon")) { Wear(TEXT("Sphere"), TEXT("head"), {-2, 0, 12}, {24, 23, 24}, L.Mark); Wear(TEXT("Cube"), TEXT("spine_03"), {24, 0, -6}, {22, 42, 18}, {.42f, .39f, .33f}); }
	if (Who == TEXT("nuri")) { Wear(TEXT("Sphere"), TEXT("hand_l"), {0, 0, -5}, {13, 11, 19}, L.Mark); Wear(TEXT("Sphere"), TEXT("hand_r"), {0, 0, -5}, {13, 11, 19}, L.Mark); Wear(TEXT("Sphere"), TEXT("head"), {-5, 0, 11}, {22, 21, 25}, {.07f, .035f, .02f}); }
	if (Who == TEXT("baru")) Wear(TEXT("Sphere"), TEXT("head"), {1, 0, 19}, {29, 27, 12}, L.Mark);
	if (Who == TEXT("boran")) { Wear(TEXT("Cylinder"), TEXT("head"), {0, 0, 19}, {23, 23, 8}, L.Mark); Wear(TEXT("Cube"), TEXT("spine_04"), {0, 0, 4}, {34, 62, 16}, {.07f, .065f, .06f}); }
	if (Who == TEXT("deoksan")) Wear(TEXT("Sphere"), TEXT("head"), {-4, 0, 11}, {22, 21, 24}, L.Mark);   // 흰머리
	if (Who == TEXT("yeoul")) Wear(TEXT("Sphere"), TEXT("head"), {-4, 0, 11}, {23, 22, 26}, L.Mark);
	if (Who == TEXT("soeun")) Wear(TEXT("Sphere"), TEXT("head"), {-4, 0, 11}, {22, 21, 24}, {.028f, .02f, .017f});
	// 연두와 연호는 같은 연두색 머리띠를 맨다. 조합 표시다.
	if (Who == TEXT("yeondu") || Who == TEXT("yeonho")) { Wear(TEXT("Sphere"), TEXT("head"), {-4, 0, 11}, {22, 21, 24}, {.05f, .035f, .02f}); Wear(TEXT("Cylinder"), TEXT("head"), {0, 0, 12}, {24, 24, 4}, L.Mark); }
	if (Who == TEXT("yeondu")) Wear(TEXT("Cube"), TEXT("spine_03"), {14, 12, -4}, {5, 22, 30}, {.36f, .30f, .20f});   // 짐표 묶음
	if (Who == TEXT("pau")) Wear(TEXT("Sphere"), TEXT("head"), {-6, 0, 9}, {24, 23, 27}, L.Mark);
	// 첫 고리 사람들. 구역마다 한눈에 갈리는 물건 하나
	if (Who == TEXT("eungyeol")) { Wear(TEXT("Sphere"), TEXT("head"), {-4, 0, 11}, {22, 21, 24}, {.20f, .20f, .21f}); Wear(TEXT("Cylinder"), TEXT("hand_r"), {0, 0, -4}, {9, 9, 16}, L.Mark); }
	if (Who == TEXT("garam")) Wear(TEXT("Sphere"), TEXT("head"), {-4, 0, 11}, {22, 21, 24}, L.Mark);
	if (Who == TEXT("seorim")) { Wear(TEXT("Cylinder"), TEXT("head"), {0, 0, 20}, {30, 30, 6}, {.04f, .03f, .03f}); Wear(TEXT("Cylinder"), TEXT("hand_l"), {0, 0, -10}, {4, 4, 70}, L.Mark); }
	if (Who == TEXT("tuga") || Who == TEXT("kum") || Who == TEXT("oreu") || Who == TEXT("dengi"))
	{
		for (float S : {-1.f, 1.f}) Wear(TEXT("Cone"), TEXT("head"), {9, S * 5, 2}, {3, 3, 6}, {.33f, .30f, .24f}, FRotator(90, 0, 0));   // 엄니
		Wear(TEXT("Cube"), TEXT("spine_03"), {0, 0, -2}, {36, 50, 10}, L.Mark);
	}
	if (Who == TEXT("oreu")) Wear(TEXT("Sphere"), TEXT("head"), {-4, 0, 11}, {23, 22, 25}, L.Mark);
	if (Who == TEXT("mulsae") || Who == TEXT("galmae") || Who == TEXT("duru")) Wear(TEXT("Cylinder"), TEXT("spine_03"), {4, 0, -4}, {44, 44, 5}, L.Mark, FRotator(0, 0, 90));   // 감은 밧줄
	if (Who == TEXT("mulsae") || Who == TEXT("galmae")) Wear(TEXT("Cone"), TEXT("head"), {0, 0, 16}, {40, 40, 14}, {.18f, .15f, .08f});   // 삿갓
	if (Who == TEXT("danbi")) Wear(TEXT("Cube"), TEXT("hand_l"), {0, 0, -6}, {22, 4, 28}, {.40f, .36f, .28f});   // 장부
	if (Who == TEXT("duru")) Wear(TEXT("Cube"), TEXT("spine_03"), {-20, 0, 0}, {30, 40, 40}, {.20f, .14f, .07f});   // 등짐
	if (Who == TEXT("sori") || Who == TEXT("neoul") || Who == TEXT("darae")) Wear(TEXT("Cone"), TEXT("neck_01"), {-4, 0, 14}, {34, 34, 36}, L.Cloth * 1.4f);   // 두건
	if (Who == TEXT("neoul")) Wear(TEXT("Cylinder"), TEXT("hand_r"), {0, 0, -30}, {5, 5, 150}, {.06f, .045f, .03f});   // 지팡이
}

void ALLFigure::Pose(EPose P)
{
	if (P == Now) return;
	Now = P;
	const int32 I = static_cast<int32>(P) - 1;
	if (Anims.IsValidIndex(I) && Anims[I]) Body->PlayAnimation(Anims[I], P != EPose::Fall);
}

void ALLFigure::WalkTo(const FVector& P, float S) { Goal = FVector(P.X, P.Y, 0); Speed = S; bMoving = true; Leader = nullptr; }
void ALLFigure::Follow(AActor* A) { Leader = A; Speed = 420; }
void ALLFigure::Stop() { bMoving = false; Leader = nullptr; Pose(EPose::Idle); }
void ALLFigure::Collapse() { Stop(); Pose(EPose::Fall); Dead = 1.7f; }

void ALLFigure::Kneel()
{
	// 앉는 동작이 없어, 외투 자락째 땅에 주저앉은 모양으로 낮추고 고개를 숙인다
	Stop(); bLie = true;
	SetActorLocation(GetActorLocation() - FVector(0, 0, 68 * GetActorScale3D().Z));
	SetActorRotation(FRotator(-13, GetActorRotation().Yaw, 0));
}

void ALLFigure::Rise()
{
	if (!bLie) return;
	bLie = false;
	const FVector P = GetActorLocation();
	SetActorLocationAndRotation(FVector(P.X, P.Y, LLWorld::Height(P.X)), FRotator(0, GetActorRotation().Yaw, 0));
}

void ALLFigure::Dress()
{
	Items.Add(Wear(TEXT("Cube"), TEXT("pelvis"), {6, -30, 8}, {44, 18, 34}, {.30f, .15f, .06f}));
	Items.Add(Wear(TEXT("Cube"), TEXT("foot_l"), {4, 0, 12}, {34, 17, 40}, {.33f, .20f, .10f}));
	Items.Add(Wear(TEXT("Sphere"), TEXT("spine_04"), {25, 0, -4}, {15, 15, 15}, {.65f, .45f, .12f}));
}

void ALLFigure::Carry()
{
	Items.Add(Wear(TEXT("Cube"), TEXT("spine_03"), {-22, 0, -4}, {30, 46, 52}, {.22f, .16f, .09f}));
	Items.Add(Wear(TEXT("Sphere"), TEXT("spine_04"), {25, 0, -4}, {13, 13, 13}, {.65f, .45f, .12f}));
}

void ALLFigure::DropItem(int32 I)
{
	if (!Items.IsValidIndex(I)) return;
	Items[I]->DetachFromComponent(FDetachmentTransformRules::KeepWorldTransform);
	const FVector P = Items[I]->GetComponentLocation();
	Items[I]->SetWorldLocation(FVector(P.X, P.Y, 10));
}

void ALLFigure::Tick(float Dt)
{
	Super::Tick(Dt);
	if (bLie) return;
	if (Dead >= 0) { Dead -= Dt; if (Dead < 0) Destroy(); return; }
	const FVector Here = GetActorLocation();
	if (Leader.IsValid())
	{
		const FVector L = Leader->GetActorLocation();
		const float D = FVector::Dist2D(L, Here);
		bMoving = D > (bMoving ? Gap : Gap + 60);
		Goal = FVector(L.X, L.Y, 0);
		Speed = FMath::Clamp(D * 2.0f, FMath::Min(180.f, Pace), Pace);
	}
	FVector Face = LookAt.IsValid() ? LookAt->GetActorLocation() - Here : GetActorForwardVector();
	if (bMoving)
	{
		const FVector To = (Goal - Here) * FVector(1, 1, 0);
		const float Step = Speed * Dt;
		if (!Leader.IsValid() && To.Size() <= Step + 5) { SetActorLocation(FVector(Goal.X, Goal.Y, LLWorld::Height(Goal.X))); bMoving = false; }
		else
		{
			FVector P = Here + To.GetSafeNormal() * Step;
			P.Z = LLWorld::Height(P.X);
			SetActorLocation(P); Face = To;
			StepLeft -= Step;
			if (StepLeft <= 0)
			{
				StepLeft = Speed > 350 ? 120 : 72; ++StepCount;
				if (bSteps) UGameplayStatics::PlaySoundAtLocation(this, LLWorld::Sound(FString::Printf(TEXT("step%d"), FMath::RandRange(0, 3))), GetActorLocation(), .9f, FMath::FRandRange(.92f, 1.08f), 0, StepFall);
			}
		}
	}
	Pose(!bMoving ? EPose::Idle : Speed > 350 ? EPose::Jog : EPose::Walk);
	Face.Z = 0;
	if (!Face.IsNearlyZero()) SetActorRotation(FMath::RInterpTo(GetActorRotation(), Face.Rotation(), Dt, 6));
}
