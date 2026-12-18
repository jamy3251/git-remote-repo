#include "Game/LLPlayer.h"
#include "Camera/CameraComponent.h"
#include "Components/CapsuleComponent.h"
#include "Components/PointLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/World.h"
#include "Game/LLGameMode.h"
#include "Game/LLWorld.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "Kismet/GameplayStatics.h"

ALLPlayer::ALLPlayer()
{
	PrimaryActorTick.bCanEverTick = true;
	GetCapsuleComponent()->InitCapsuleSize(30, 86);
	Camera = CreateDefaultSubobject<UCameraComponent>(TEXT("Camera"));
	Camera->SetupAttachment(RootComponent);
	Camera->SetRelativeLocation(FVector(0, 0, 72));   // 눈높이 158cm
	Camera->bUsePawnControlRotation = true;
	Camera->SetFieldOfView(84);
	Hand = CreateDefaultSubobject<USceneComponent>(TEXT("Hand"));
	Hand->SetupAttachment(Camera);
	Hand->SetRelativeLocation(FVector(48, -27, -24));
	Light = CreateDefaultSubobject<UPointLightComponent>(TEXT("Light"));
	Light->SetupAttachment(Hand);
	Light->SetRelativeLocation(FVector(6, 0, 4));
	Light->SetIntensityUnits(ELightUnits::Candelas);
	Light->SetAttenuationRadius(1500); Light->SetSourceRadius(4); Light->SetLightColor(FLinearColor(1, .60f, .29f));
	auto Part = [this](const TCHAR* N) { auto* C = CreateDefaultSubobject<UStaticMeshComponent>(N); C->SetCollisionEnabled(ECollisionEnabled::NoCollision); C->SetCastShadow(false); return C; };
	Bulb = Part(TEXT("Bulb")); Bulb->SetupAttachment(Hand);
	Cage = Part(TEXT("Cage")); Cage->SetupAttachment(Hand);
	Cap = Part(TEXT("Cap")); Cap->SetupAttachment(Hand);
	for (const TCHAR* N : {TEXT("Bar0"), TEXT("Bar1"), TEXT("Bar2")}) { Bars.Add(Part(N)); Bars.Last()->SetupAttachment(Hand); }
	Bowl = Part(TEXT("Bowl")); Bowl->SetupAttachment(Camera);
	Post = Part(TEXT("Post")); Post->SetupAttachment(Camera);
	GetCharacterMovement()->MaxWalkSpeed = 380;
	GetCharacterMovement()->BrakingDecelerationWalking = 1600;
	bUseControllerRotationYaw = true;
}

FVector ALLPlayer::Eye() const { return Camera->GetComponentLocation(); }

void ALLPlayer::BeginPlay()
{
	Super::BeginPlay();
	Bulb->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere")));
	Bulb->SetMaterial(0, LLWorld::Glow({3.2f, 1.5f, .5f})); Bulb->SetRelativeScale3D(FVector(.018f, .018f, .04f));
	Cage->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder")));
	Cage->SetMaterial(0, LLWorld::Flat({.03f, .025f, .02f}, .4f)); Cage->SetRelativeScale3D(FVector(.11f, .11f, .025f)); Cage->SetRelativeLocation(FVector(0, 0, -6));
	// 등잔: 받침, 뚜껑, 살 셋. 높이 들어 올렸을 때 접시가 아니라 등으로 보이게 한다
	Cap->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cone.Cone")));
	Cap->SetMaterial(0, LLWorld::Flat({.03f, .025f, .02f}, .4f)); Cap->SetRelativeScale3D(FVector(.10f, .10f, .05f)); Cap->SetRelativeLocation(FVector(0, 0, 11));
	for (int32 i = 0; i < Bars.Num(); ++i)
	{
		const float A = i * 2 * PI / 3;
		Bars[i]->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder")));
		Bars[i]->SetMaterial(0, LLWorld::Flat({.03f, .025f, .02f}, .4f)); Bars[i]->SetRelativeScale3D(FVector(.008f, .008f, .17f)); Bars[i]->SetRelativeLocation(FVector(FMath::Cos(A) * 4.6f, FMath::Sin(A) * 4.6f, 2.5f));
	}
	Bowl->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder")));
	Bowl->SetMaterial(0, LLWorld::Flat({.36f, .20f, .11f}, .5f)); Bowl->SetRelativeScale3D(FVector(.24f, .24f, .10f)); Bowl->SetRelativeLocation(FVector(55, 14, -30));
	Post->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder")));
	Post->SetMaterial(0, LLWorld::Flat({.12f, .07f, .04f})); Post->SetRelativeScale3D(FVector(.13f, .13f, 2.6f)); Post->SetRelativeLocationAndRotation(FVector(20, 46, -10), FRotator(-80, 17, 0));
	SetLantern(false); SetBowl(false); SetPost(false);
	Last = GetActorLocation();
}

void ALLPlayer::SetLantern(bool b) { bLantern = b; Hand->SetVisibility(b, true); }
void ALLPlayer::SetPost(bool b) { Post->SetVisibility(b); }
void ALLPlayer::SetCovered(bool b) { bCovered = b; Cap->SetRelativeScale3D(b ? FVector(.16f, .16f, .14f) : FVector(.10f, .10f, .05f)); Cap->SetRelativeLocation(FVector(0, 0, b ? 4 : 11)); }
void ALLPlayer::SetBowl(bool b) { bBowl = b; Bowl->SetVisibility(b); }

void ALLPlayer::Tick(float Dt)
{
	Super::Tick(Dt);
	Time += Dt;
	FlareLeft = FMath::Max(0.f, FlareLeft - Dt);
	const float Flick = 1 + .06f * FMath::Sin(Time * 11) + .05f * FMath::Sin(Time * 23.7f);
	const float Boost = 1 + 7 * FMath::Square(FlareLeft / 1.3f);
	Light->SetIntensity(bLantern ? 7.5f * (.25f + .75f * Flame) * (Flame > 0 ? 1 : 0) * Flick * Boost * (bCovered && FlareLeft <= 0 ? .16f : 1) : 0);
	Light->SetAttenuationRadius(FlareLeft > 0 ? 3000 : bCovered ? 520 : 1500);
	Hand->SetRelativeLocation(FMath::VInterpTo(Hand->GetRelativeLocation(), FlareLeft > 0 ? FVector(66, -20, 16) : FVector(48, -27, -24), Dt, 9));
	Bulb->SetRelativeScale3D(FVector(.018f, .018f, .04f) * (.35f + .65f * Flame));
	StepLeft -= FVector::Dist2D(GetActorLocation(), Last);
	Last = GetActorLocation();
	if (StepLeft <= 0)
	{
		StepLeft = 78;
		if (Last.X > 20 || Last.X < -1300 || FMath::Abs(Last.Y) > 560) UGameplayStatics::PlaySound2D(this, LLWorld::Sound(FString::Printf(TEXT("step%d"), FMath::RandRange(0, 3))), .3f, FMath::FRandRange(.8f, .9f));
	}
}

void ALLController::PlayerTick(float Dt)
{
	Super::PlayerTick(Dt);
	ALLGameMode* G = GetWorld()->GetAuthGameMode<ALLGameMode>();
	ALLPlayer* P = Cast<ALLPlayer>(GetPawn());
	if (!G || !P || bBot) return;
	float X = 0, Y = 0;
	GetInputMouseDelta(X, Y);
	if (!P->bFrozen)
	{
		FRotator R = GetControlRotation();
		R.Yaw += X * 1.6f; R.Pitch = FMath::Clamp(FRotator::NormalizeAxis(R.Pitch + Y * 1.6f), -80.f, 80.f); R.Roll = 0;
		SetControlRotation(R);
		const FRotator Yaw(0, R.Yaw, 0);
		const float Fwd = IsInputKeyDown(EKeys::W) - IsInputKeyDown(EKeys::S), Side = IsInputKeyDown(EKeys::D) - IsInputKeyDown(EKeys::A);
		P->AddMovementInput(Yaw.Vector() * Fwd + FRotationMatrix(Yaw).GetScaledAxis(EAxis::Y) * Side);
	}
	if (WasInputKeyJustPressed(EKeys::E)) G->Use();
	if (WasInputKeyJustPressed(EKeys::F)) G->RaiseLight();
	if (WasInputKeyJustPressed(EKeys::R)) G->Cover();
	if (WasInputKeyJustPressed(EKeys::Q) || WasInputKeyJustPressed(EKeys::Tab)) G->bNotebook = !G->bNotebook;
	if (WasInputKeyJustPressed(EKeys::Escape)) G->ToggleQuit();
	if (WasInputKeyJustPressed(EKeys::X) && G->bQuitAsk) G->Quit();
	const FKey Keys[] = {EKeys::One, EKeys::Two, EKeys::Three, EKeys::Four, EKeys::Five, EKeys::Six, EKeys::Seven, EKeys::Eight, EKeys::Nine};
	for (int32 i = 0; i < 9; ++i) if (WasInputKeyJustPressed(Keys[i])) G->Number(i);
}
